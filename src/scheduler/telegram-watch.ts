/**
 * Lembra que o Telegram deixou de aceitar uma mensagem e que a conferência
 * diária ainda não saiu, para o robô tentar de novo e o sinal de vida contar ao
 * vigia externo: com o Telegram fora, nenhum aviso do robô chega. Fica no
 * armazenamento do Durable Object, porque a falha precisa durar entre um minuto
 * e outro do Cron.
 */
import { TELEGRAM_RETRY_MS } from '../config';
import { errorMessage } from '../lib/error';
import type { DailyReport } from '../report/run';
import type { Notifier } from '../telegram/client';

/** Chaves no armazenamento do objeto. */
const OUTAGE = 'telegramOutage';
const UNSENT_DAILY = 'unsentDaily';

interface Outage {
	/** A primeira mensagem que não saiu. */
	since: number;
	/** O último envio que falhou. */
	triedAt: number;
}

interface UnsentDaily {
	kind: NonNullable<DailyReport['unsent']>;
	/** A primeira tentativa. */
	since: number;
	triedAt: number;
}

export class TelegramWatch {
	constructor(private readonly storage: Pick<DurableObjectStorage, 'get' | 'put' | 'delete'>) {}

	/** O envio que anota a falha e, quando uma mensagem sai, apaga a anotação. */
	watch(send: Notifier, now: number): Notifier {
		return async (message) => {
			try {
				await send(message);
			} catch (e) {
				await this.record(async () => {
					const outage = await this.outage();
					await this.storage.put<Outage>(OUTAGE, { since: outage?.since ?? now, triedAt: now });
				});
				throw e;
			}
			await this.record(async () => {
				if (await this.outage()) await this.storage.delete(OUTAGE);
			});
		};
	}

	outage(): Promise<Outage | undefined> {
		return this.storage.get<Outage>(OUTAGE);
	}

	unsentDaily(): Promise<UnsentDaily | undefined> {
		return this.storage.get<UnsentDaily>(UNSENT_DAILY);
	}

	/**
	 * A conferência diária vai começar: já fica anotada como não feita. Assim ela é
	 * tentada de novo também se um erro ou um corte no meio parar tudo antes do envio.
	 */
	async dailyStarted(kind: UnsentDaily['kind'], now: number): Promise<void> {
		await this.record(async () => {
			const before = await this.unsentDaily();
			await this.storage.put<UnsentDaily>(UNSENT_DAILY, { kind, since: before?.since ?? now, triedAt: now });
		});
	}

	/** A mensagem diária saiu, ou não havia o que mandar: apaga a anotação do `dailyStarted`. */
	async dailyDone({ unsent }: DailyReport): Promise<void> {
		if (!unsent) await this.record(async () => void (await this.storage.delete(UNSENT_DAILY)));
	}

	/** A conferência diária já falhou mais de uma vez. */
	async dailyStuck(): Promise<boolean> {
		const unsent = await this.unsentDaily();
		return unsent !== undefined && unsent.triedAt > unsent.since;
	}

	/** Uma falha ao anotar não pode mudar o resultado do envio: a mensagem que saiu seria mandada de novo. */
	private async record(write: () => Promise<void>): Promise<void> {
		try {
			await write();
		} catch (e) {
			console.error({ message: 'situação do Telegram não foi gravada', error: errorMessage(e) });
		}
	}
}

/** Já passou tempo bastante desde a última tentativa. */
export function retryDue(last: { triedAt: number }, now: number): boolean {
	return now - last.triedAt >= TELEGRAM_RETRY_MS;
}
