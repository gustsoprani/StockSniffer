/**
 * A visita que para num erro do robô: um bug, ou o banco que não respondeu. O
 * erro continua subindo para quem pediu a visita. Aqui ele vira contagem, para o
 * Telegram e o vigia externo avisarem quando se repete. Sem ela, a visita só se
 * repetiria a cada RESERVATION_MS, e ninguém ficaria sabendo.
 *
 * Nada aqui lança erro: quem tem que aparecer é o que parou a visita.
 */
import { sendSourceFailingAlert } from '../alerts/send';
import { RESERVATION_MS } from '../config';
import { saveCheckFailure } from '../db/sources';
import { countStoreError } from '../db/stores';
import type { Source, Store } from '../db/types';
import { errorMessage } from '../lib/error';
import { nextCheckAt, nextStoreCheckAt } from '../scheduler/next-check';
import type { CheckDeps } from './deps';

/**
 * Soma uma falha na fonte e avisa quando ela chega às falhas seguidas do alerta.
 * `source` é a fonte antes da visita: o erro pode vir depois de uma leitura já
 * gravada, que zerou a contagem.
 */
export async function recordSourceError(
	db: D1Database,
	{ source, store }: { source: Source; store: Store },
	cause: unknown,
	{ random, notify }: Pick<CheckDeps, 'random' | 'notify'>,
	now: number,
): Promise<void> {
	const failure = { outcome: 'robot_error', error: { message: errorMessage(cause) }, failCount: source.failCount + 1 } as const;
	// A primeira vez volta logo: um erro passageiro do banco não pode custar 15 min no meio de uma reposição.
	const next = source.lastOutcome === 'robot_error' ? nextCheckAt(failure, now, random) : now + RESERVATION_MS;
	await logged({ sourceId: source.id, failCount: failure.failCount }, cause, async () => {
		await saveCheckFailure(db, source.id, { ...failure, nextCheckAt: next }, now);
		return notify && sendSourceFailingAlert(db, source, store, failure, notify, now);
	});
}

/** Conta o erro na visita à loja. Quem avisa é a conferência da saúde do robô (`report/health.ts`). */
export async function recordStoreError(db: D1Database, store: Store, cause: unknown, random: () => number, now: number): Promise<void> {
	await logged({ storeId: store.id, errorStreak: store.errorStreak + 1 }, cause, () =>
		countStoreError(db, store.id, nextStoreCheckAt(now, random), now),
	);
}

/** Uma linha no log com o erro que parou a visita, e outra se nem o registro dele deu certo. */
async function logged(subject: Record<string, number>, cause: unknown, record: () => Promise<unknown>): Promise<void> {
	const line = { message: 'erro do robô', ...subject, error: errorMessage(cause), stack: cause instanceof Error ? cause.stack : undefined };
	try {
		const alerts = await record();
		console.error(alerts ? { ...line, alerts } : line);
	} catch (e) {
		console.error(line);
		console.error({ message: 'o erro do robô não foi registrado', ...subject, error: errorMessage(e) });
	}
}
