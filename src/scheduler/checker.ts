import { DurableObject } from 'cloudflare:workers';
import { type AlertReport, sendLongBlockedAlerts } from '../alerts/send';
import { type CheckDeps, type CheckReport, checkSource } from '../check/check-source';
import { type StoreCheckReport, checkStore } from '../check/check-store';
import { type Preview, previewPage } from '../check/preview';
import type { StoreBlock } from '../check/store-block';
import { TELEGRAM_UPDATE_TTL_MS } from '../config';
import { pruneUpdates } from '../db/telegram-updates';
import { fetchPage, photoExists } from '../fetcher';
import { errorMessage } from '../lib/error';
import { isHeartbeatMinute, sendHeartbeat } from '../report/heartbeat';
import { telegramBackMessage } from '../report/messages';
import { type DailyReport, isSummaryDay, runDailyReport } from '../report/run';
import { getAdapter } from '../stores/registry';
import { type Notifier, botFromEnv, notifierFromEnv, updateMenuFromEnv, webhookInfoFromEnv } from '../telegram/client';
import { receiveUpdate } from '../telegram/receive';
import type { BotUpdate } from '../telegram/update';
import { InFlight } from './in-flight';
import { type RunReport, runDueChecks } from './run';
import { TelegramWatch, retryDue } from './telegram-watch';

/** Chave no armazenamento do objeto: o último sinal de vida achou falha. */
const HEARTBEAT_FAILED = 'heartbeatFailed';

/**
 * Executa as checagens e os comandos do bot. É um Durable Object por causa do
 * limite de CPU: no plano grátis, cada chamada a um Durable Object tem 30 s de
 * CPU, e o Worker, 10 ms. O estado das checagens fica no D1. Um campo daqui só
 * serve durante uma chamada, como as visitas em andamento: parado por uns 10 s,
 * o objeto sai da memória, e isso acontece entre um minuto e outro do Cron. O
 * que é só dele e precisa durar, HEARTBEAT_FAILED e o que o TelegramWatch anota,
 * fica no armazenamento do objeto.
 */
export class Checker extends DurableObject<Env> {
	// Enquanto uma busca espera a loja, o objeto atende outras chamadas. Sem isto, o Checar tocado no meio da visita
	// do Cron visitaria a mesma peça de novo, e a mesma mudança sairia em dois alertas e dois registros no histórico.
	private readonly sourceVisits = new InFlight<CheckReport>();
	private readonly storeVisits = new InFlight<StoreCheckReport>();
	private readonly telegram = new TelegramWatch(this.ctx.storage);

	/** Uma execução do agendador. No fim, nos minutos certos, o aviso de loja que bloqueia há horas e o sinal de vida. */
	async runDue(now: number): Promise<RunReport> {
		const report = await runDueChecks(this.env.DB, now, {
			source: (id) => this.checkOne(id, now, 'cron'),
			store: (id) => this.checkStoreOne(id, now, 'cron'),
		});
		for (const { subject, id, message } of report.errors) {
			console.error(`checagem da ${subject === 'store' ? 'loja' : 'fonte'} ${id} falhou: ${message}`);
		}
		if (isHeartbeatMinute(now)) {
			await this.warnLongBlocked(now);
			await this.retryTelegram(now);
			await this.heartbeat(now);
		}
		return report;
	}

	private async heartbeat(now: number): Promise<void> {
		const failedBefore = (await this.ctx.storage.get<boolean>(HEARTBEAT_FAILED)) ?? false;
		const telegramDown = (await this.telegram.outage()) !== undefined;
		const dailyStuck = await this.telegram.dailyStuck();
		const failed = await sendHeartbeat(this.env, now, { failedBefore, telegramDown, dailyStuck });
		if (failed !== failedBefore) await this.ctx.storage.put(HEARTBEAT_FAILED, failed);
	}

	/** Um erro aqui não pode calar o sinal de vida, que vem depois. */
	private async warnLongBlocked(now: number): Promise<void> {
		try {
			for (const { storeId, alerts } of await sendLongBlockedAlerts(this.env.DB, this.notifier(now), now)) {
				logAlerts({ storeId }, alerts, 'cron');
			}
		} catch (e) {
			console.error({ message: 'aviso de loja bloqueando', error: errorMessage(e) });
		}
	}

	/**
	 * Tenta de novo, de hora em hora, a conferência diária que não saiu. Sem ela, e
	 * com o Telegram ainda dado como fora, manda um aviso curto: num dia quieto não
	 * há outro envio que mostre que ele voltou, e o vigia ficaria em falha. Os
	 * alertas têm a sua própria nova tentativa, e o primeiro que sai já resolve.
	 */
	private async retryTelegram(now: number): Promise<void> {
		try {
			const unsent = await this.telegram.unsentDaily();
			// A mesma mensagem que não saiu: a conferência de domingo, tentada de madrugada, não vira o resumo de segunda.
			if (unsent && retryDue(unsent, now)) await this.runDaily(now, unsent.kind === 'weekly');
			const outage = await this.telegram.outage();
			if (outage && retryDue(outage, now)) await this.notifier(now)(telegramBackMessage(outage.since));
		} catch (e) {
			console.error({ message: 'nova tentativa no Telegram', error: errorMessage(e) });
		}
	}

	/**
	 * A tarefa diária: conferência de saúde e, no dia dele, o resumo semanal.
	 * `weekly` diz se é para mandar o resumo. Sem ele, vai no dia certo ou quando
	 * o último não saiu: uma segunda com problema não pode deixar a semana sem
	 * resumo. Depois, apaga os updates do Telegram antigos e atualiza o menu de
	 * comandos do bot.
	 */
	async runDaily(now: number, weekly?: boolean): Promise<DailyReport> {
		const deps = { notify: this.notifier(now), webhookInfo: () => webhookInfoFromEnv(this.env) };
		const summary = weekly ?? ((await this.telegram.unsentDaily())?.kind === 'weekly' || isSummaryDay(now));
		await this.telegram.dailyStarted(summary ? 'weekly' : 'health', now);
		const report = await runDailyReport(this.env.DB, now, deps, { weekly: summary });
		await this.telegram.dailyDone(report);
		const updatesPruned = await pruneUpdates(this.env.DB, now - TELEGRAM_UPDATE_TTL_MS);
		const problems = asText(report.problems.map((p) => p.kind));
		const line = { message: 'resumo', sent: report.sent, problems, error: report.error, updatesPruned };
		if (report.error) console.error(line);
		else console.log(line);
		await this.updateMenu();
		return report;
	}

	/** O menu desatualizado não atrapalha nada: o erro só vai para o log, e amanhã ele é mandado de novo. */
	private async updateMenu(): Promise<void> {
		try {
			await updateMenuFromEnv(this.env);
		} catch (e) {
			console.error({ message: 'menu do Telegram não foi atualizado', error: errorMessage(e) });
		}
	}

	/** Um update do Telegram, que o webhook já conferiu. */
	async receiveUpdate(update: BotUpdate, now: number): Promise<void> {
		await receiveUpdate(update, { db: this.env.DB, bot: botFromEnv(this.env), checker: this, chatId: update.chatId, now });
	}

	/** Checa uma fonte agora. Se ela já está sendo visitada, espera e devolve o resultado dessa visita. */
	async checkOne(sourceId: number, now: number, origin: CheckOrigin): Promise<CheckReport> {
		if (this.sourceVisits.has(sourceId)) console.log({ message: 'visita aproveitada', origin, sourceId });
		return this.sourceVisits.run(sourceId, async () => {
			const report = await checkSource(this.env.DB, sourceId, now, this.deps(now));
			logCheck(report, origin, now);
			return report;
		});
	}

	/** Espera a visita à fonte que estiver em andamento, se houver, para ela não gravar por cima de uma mudança no cadastro. */
	async visitSettled(sourceId: number): Promise<void> {
		await this.sourceVisits.settled(sourceId);
	}

	/** Checa a home de uma loja agora, com a mesma regra da fonte. */
	async checkStoreOne(storeId: number, now: number, origin: CheckOrigin): Promise<StoreCheckReport> {
		if (this.storeVisits.has(storeId)) console.log({ message: 'visita aproveitada', origin, storeId });
		return this.storeVisits.run(storeId, async () => {
			const report = await checkStore(this.env.DB, storeId, now, this.deps(now));
			logStoreCheck(report, origin, now);
			return report;
		});
	}

	/**
	 * Lê a página de uma peça sem gravar nada (a prévia do /add). Sem
	 * `adapterId`, o módulo é reconhecido pela página.
	 */
	async preview(url: string, adapterId?: string): Promise<Preview> {
		const adapter = adapterId === undefined ? undefined : getAdapter(adapterId);
		if (adapterId !== undefined && !adapter) throw new Error(`módulo de loja "${adapterId}" não registrado`);
		return previewPage(url, adapter, fetchPage, photoExists);
	}

	private deps(now: number): Partial<CheckDeps> {
		return { notify: this.notifier(now), photoExists };
	}

	/** O envio dos avisos do robô. As respostas aos comandos não passam por aqui: quem mandou o comando vê que não veio resposta. */
	private notifier(now: number): Notifier {
		return this.telegram.watch(notifierFromEnv(this.env), now);
	}
}

/** Quem pediu a checagem: o agendador, um toque ou comando no bot, ou uma rota /dev. */
export type CheckOrigin = 'cron' | 'bot' | 'dev';

// O D1 só guarda o último resultado de cada fonte e de cada loja; o histórico das checagens fica no log.

/** Uma lista no log não serve de filtro no Observability; um texto serve. */
function asText(list: readonly string[]): string {
	return list.join(', ');
}

function logCheck(check: CheckReport, origin: CheckOrigin, now: number) {
	console.log(checkLog(check, origin, now));
	logAlerts({ sourceId: check.sourceId }, check.alerts, origin);
	if (check.storeAlerts) logAlerts({ storeId: check.storeAlerts.storeId }, check.storeAlerts.alerts, origin);
}

function logStoreCheck(check: StoreCheckReport, origin: CheckOrigin, now: number) {
	console.log(storeLog(check, origin, now));
	logAlerts({ storeId: check.storeId }, check.alerts, origin);
	for (const { sourceId, alerts } of check.failingAlerts ?? []) logAlerts({ sourceId }, alerts, origin);
}

/** Uma linha por mensagem; a que não saiu vai como erro, para aparecer no filtro de erros do Observability. */
function logAlerts(subject: { sourceId: number } | { storeId: number }, alerts: AlertReport | undefined, origin: CheckOrigin) {
	if (!alerts) return;
	const line = { message: 'alerta', origin, ...subject, types: asText(alerts.types), error: alerts.error };
	if (alerts.error) console.error(line);
	else console.log(line);
}

function minutesUntil(at: number, now: number): number {
	return Number(((at - now) / 60_000).toFixed(1));
}

function blockLog(block: StoreBlock | undefined, now: number) {
	return block && { streak: block.streak, untilInMin: minutesUntil(block.until, now) };
}

/** O Observability indexa os campos do objeto: dá para filtrar e agrupar por `outcome`, por exemplo. */
function checkLog(check: CheckReport, origin: CheckOrigin, now: number) {
	const {
		sourceId,
		outcome,
		state,
		error,
		snapshotRecorded,
		nextCheckAt,
		storeClosed,
		notifyAttempts,
		lostAlert,
		missingSizes,
		jump,
		newBaseline,
		storeBlock,
		storeReleased,
		headers,
	} = check;
	const nextCheckInMin = minutesUntil(nextCheckAt, now);
	return {
		message: 'checagem',
		origin,
		sourceId,
		outcome,
		state,
		error,
		snapshotRecorded,
		nextCheckInMin,
		storeClosed,
		notifyAttempts,
		lostAlert,
		missingSizes: missingSizes && asText(missingSizes),
		jump,
		newBaseline,
		storeBlock: blockLog(storeBlock, now),
		storeReleased,
		headers,
	};
}

function storeLog(check: StoreCheckReport, origin: CheckOrigin, now: number) {
	const { storeId, verdict, reason, linkCount, probe, change, nextCheckAt, storeBlock, storeReleased } = check;
	const nextCheckInMin = nextCheckAt === null ? null : minutesUntil(nextCheckAt, now);
	return {
		message: 'loja',
		origin,
		storeId,
		verdict,
		reason,
		linkCount,
		probe,
		change,
		nextCheckInMin,
		storeBlock: blockLog(storeBlock, now),
		storeReleased,
	};
}

/** O que as rotas HTTP e o bot usam do Checker. Os testes trocam por uma versão que roda no próprio teste. */
export interface CheckerApi {
	checkOne(sourceId: number, now: number, origin: CheckOrigin): Promise<CheckReport>;
	checkStoreOne(storeId: number, now: number, origin: CheckOrigin): Promise<StoreCheckReport>;
	visitSettled(sourceId: number): Promise<void>;
	runDue(now: number): Promise<RunReport>;
	runDaily(now: number, weekly?: boolean): Promise<DailyReport>;
	preview(url: string, adapterId?: string): Promise<Preview>;
	receiveUpdate(update: BotUpdate, now: number): Promise<void>;
}

/**
 * Todas as chamadas vão para a mesma instância. A dica `sam` não leva a
 * instância para a América do Sul: segundo a documentação da Cloudflare, um
 * Durable Object com essa dica nasce no leste da América do Norte, e o log de
 * 14/12/2026 mostrou o `checker-sam` em ORD (Chicago). Fica assim porque trocar o
 * nome criaria outra instância sem ganho. A primeira, `checker`, ficou sem uso (o
 * estado fica no D1, nada se perdeu).
 */
export function getChecker(env: { CHECKER: DurableObjectNamespace<Checker> }): DurableObjectStub<Checker> {
	return env.CHECKER.getByName('checker-sam', { locationHint: 'sam' });
}
