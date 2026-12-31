import {
	type HeldAlert,
	type LastError,
	type Outcome,
	type PagePhoto,
	type PriceAnchor,
	type SizeReading,
	type Source,
	type SourceState,
	type Store,
	parseOutcome,
} from './types';

interface SourceRow {
	id: number;
	product_id: number;
	store_id: number;
	url: string;
	size_label: string;
	active: number;
	next_check_at: number;
	last_checked_at: number | null;
	fail_count: number;
	last_outcome: string | null;
	last_error: string | null;
	price_cents: number | null;
	pix_price_cents: number | null;
	list_price_cents: number | null;
	available: number | null;
	stock: number | null;
	image_url: string | null;
	image_page_url: string | null;
	page_at: number | null;
	notify_attempts: number;
	pending_alert_json: string | null;
	lost_alert_json: string | null;
	size_missing_since: number | null;
	suspect_count: number;
	suspect_variant_ids: string | null;
	jump_seen_at: number | null;
	jump_seen_value: string | null;
	anchor_pix_cents: number | null;
	anchor_card_cents: number | null;
	my_sizes_json: string | null;
	created_at: number;
}

function toSource(row: SourceRow): Source {
	return {
		id: row.id,
		productId: row.product_id,
		storeId: row.store_id,
		url: row.url,
		sizeLabel: row.size_label,
		active: row.active === 1,
		nextCheckAt: row.next_check_at,
		lastCheckedAt: row.last_checked_at,
		failCount: row.fail_count,
		lastOutcome: parseOutcome(row.last_outcome),
		lastError: row.last_error === null ? null : (JSON.parse(row.last_error) as LastError),
		priceCents: row.price_cents,
		pixPriceCents: row.pix_price_cents,
		listPriceCents: row.list_price_cents,
		available: row.available === null ? null : row.available === 1,
		stock: row.stock,
		imageUrl: row.image_url,
		imagePageUrl: row.image_page_url,
		pageAt: row.page_at,
		notifyAttempts: row.notify_attempts,
		pendingAlert: parseHeldAlert(row.pending_alert_json),
		lostAlert: parseHeldAlert(row.lost_alert_json),
		sizeMissingSince: row.size_missing_since,
		suspectCount: row.suspect_count,
		suspectVariantIds: row.suspect_variant_ids,
		jumpSeenAt: row.jump_seen_at,
		jumpSeenValue: row.jump_seen_value,
		anchorPixCents: row.anchor_pix_cents,
		anchorCardCents: row.anchor_card_cents,
		mySizes: row.my_sizes_json === null ? null : (JSON.parse(row.my_sizes_json) as SizeReading[]),
		createdAt: row.created_at,
	};
}

function parseHeldAlert(json: string | null): HeldAlert | null {
	return json === null ? null : (JSON.parse(json) as HeldAlert);
}

function heldAlertJson(alert: HeldAlert | null | undefined): string | null {
	return alert ? JSON.stringify(alert) : null;
}

export async function getSource(db: D1Database, id: number): Promise<Source | null> {
	const row = await db.prepare('SELECT * FROM sources WHERE id = ?').bind(id).first<SourceRow>();
	return row ? toSource(row) : null;
}

/** Todas as fontes da loja, também as pausadas. */
export async function listStoreSources(db: D1Database, storeId: number): Promise<Source[]> {
	const { results } = await db.prepare('SELECT * FROM sources WHERE store_id = ? ORDER BY id').bind(storeId).all<SourceRow>();
	return results.map(toSource);
}

/** O que as respostas do bot e a conferência diária usam da loja de cada fonte. */
export type SourceStore = Pick<
	Store,
	| 'id'
	| 'name'
	| 'domain'
	| 'status'
	| 'statusSince'
	| 'nextCheckAt'
	| 'blockStreak'
	| 'blockedUntil'
	| 'lastReadAt'
	| 'lastCheckedAt'
	| 'homeCheckedAt'
	| 'errorStreak'
>;

export interface SourceWithStore extends Source {
	store: SourceStore;
}

/** Fontes com a loja de cada uma, por produto e depois por id. Com `productId`, só as do produto. */
export async function listSourcesWithStore(db: D1Database, productId?: number): Promise<SourceWithStore[]> {
	const { results } = await db
		.prepare(
			`SELECT s.*, st.name AS store_name, st.domain AS store_domain, st.status AS store_status, st.status_since AS store_status_since,
			   st.block_streak AS store_block_streak, st.blocked_until AS store_blocked_until, st.last_read_at AS store_last_read_at,
			   st.last_checked_at AS store_last_checked_at, st.home_checked_at AS store_home_checked_at,
			   st.next_check_at AS store_next_check_at, st.error_streak AS store_error_streak
			 FROM sources s JOIN stores st ON st.id = s.store_id
			 WHERE ?1 IS NULL OR s.product_id = ?1
			 ORDER BY s.product_id, s.id`,
		)
		.bind(productId ?? null)
		.all<
			SourceRow & {
				store_name: string;
				store_domain: string;
				store_status: Store['status'];
				store_status_since: number;
				store_block_streak: number;
				store_blocked_until: number | null;
				store_last_read_at: number | null;
				store_last_checked_at: number | null;
				store_home_checked_at: number | null;
				store_next_check_at: number | null;
				store_error_streak: number;
			}
		>();
	return results.map((row) => ({
		...toSource(row),
		store: {
			id: row.store_id,
			name: row.store_name,
			domain: row.store_domain,
			status: row.store_status,
			statusSince: row.store_status_since,
			nextCheckAt: row.store_next_check_at,
			blockStreak: row.store_block_streak,
			blockedUntil: row.store_blocked_until,
			lastReadAt: row.store_last_read_at,
			lastCheckedAt: row.store_last_checked_at,
			homeCheckedAt: row.store_home_checked_at,
			errorStreak: row.store_error_streak,
		},
	}));
}

/**
 * Adia as fontes para `until`, vencidas ou não. Vem antes de uma checagem
 * pedida no bot, para o Cron não pegar a mesma fonte enquanto ela acontece. A
 * checagem grava a próxima de verdade quando termina.
 */
export async function postponeSources(db: D1Database, ids: readonly number[], until: number): Promise<void> {
	if (ids.length === 0) return;
	const placeholders = ids.map((_, i) => `?${i + 2}`).join(', ');
	await db
		.prepare(`UPDATE sources SET next_check_at = ?1 WHERE id IN (${placeholders})`)
		.bind(until, ...ids)
		.run();
}

/**
 * Grava uma checagem ok: estado atual da fonte, fail_count, tentativas de
 * alerta e leituras suspeitas zerados, sem erro, sem aviso pendente e sem salto
 * esperando confirmação, desde quando falta tamanho na página, a hora da
 * página e a próxima checagem. Sem `photo`, a foto anterior fica. Com `anchor`,
 * grava a âncora da queda de preço; o Pix nulo nela mantém o que estava. Sem
 * `lostAlert`, o aviso perdido que já estava lá continua.
 */
export async function saveCheckSuccess(
	db: D1Database,
	sourceId: number,
	check: {
		state: SourceState;
		nextCheckAt: number;
		photo?: PagePhoto;
		pageAt?: number | null;
		sizeMissingSince: number | null;
		anchor?: PriceAnchor;
		lostAlert?: HeldAlert;
	},
	now: number,
): Promise<void> {
	const { state, anchor, photo } = check;
	await db
		.prepare(
			`UPDATE sources SET
			   last_checked_at = ?, last_outcome = 'ok', last_error = NULL, fail_count = 0, notify_attempts = 0, next_check_at = ?,
			   price_cents = ?, pix_price_cents = ?, list_price_cents = ?, available = ?, stock = ?,
			   image_page_url = IIF(? IS NULL, image_page_url, ?), image_url = COALESCE(?, image_url), page_at = ?,
			   size_missing_since = ?, suspect_count = 0, suspect_variant_ids = NULL,
			   jump_seen_at = NULL, jump_seen_value = NULL,
			   anchor_pix_cents = COALESCE(?, anchor_pix_cents), anchor_card_cents = COALESCE(?, anchor_card_cents),
			   my_sizes_json = ?, pending_alert_json = NULL, lost_alert_json = COALESCE(?, lost_alert_json)
			 WHERE id = ?`,
		)
		.bind(
			now,
			check.nextCheckAt,
			state.priceCents,
			state.pixPriceCents,
			state.listPriceCents,
			state.available ? 1 : 0,
			state.stock,
			photo?.url ?? null,
			photo?.pageUrl ?? null,
			photo?.url ?? null,
			check.pageAt ?? null,
			check.sizeMissingSince,
			anchor?.pixCents ?? null,
			anchor?.cardCents ?? null,
			mySizesJson(state),
			heldAlertJson(check.lostAlert),
			sourceId,
		)
		.run();
}

/**
 * Checagem ok que não vale ainda: o alerta não saiu (o Telegram falhou) ou a
 * leitura tem um salto esperando a segunda. Atualiza a agenda, as tentativas,
 * o aviso pendente, desde quando falta tamanho, as leituras suspeitas, o
 * salto e a hora da página, mas não o estado: a próxima checagem compara de
 * novo com o estado anterior. Os ids da leitura suspeita saem: ela virou a base
 * ou deixou de esperar. Sem `lostAlert`, o aviso perdido que já estava lá
 * continua.
 */
export async function saveCheckOkKeepingState(
	db: D1Database,
	sourceId: number,
	check: Pick<
		Source,
		'nextCheckAt' | 'notifyAttempts' | 'pendingAlert' | 'sizeMissingSince' | 'suspectCount' | 'jumpSeenAt' | 'jumpSeenValue' | 'pageAt'
	> & {
		lostAlert?: HeldAlert;
	},
	now: number,
): Promise<void> {
	await db
		.prepare(
			`UPDATE sources SET
			   last_checked_at = ?, last_outcome = 'ok', last_error = NULL, fail_count = 0, notify_attempts = ?, next_check_at = ?,
			   size_missing_since = ?, suspect_count = ?, suspect_variant_ids = NULL, jump_seen_at = ?, jump_seen_value = ?,
			   page_at = ?, pending_alert_json = ?, lost_alert_json = COALESCE(?, lost_alert_json)
			 WHERE id = ?`,
		)
		.bind(
			now,
			check.notifyAttempts,
			check.nextCheckAt,
			check.sizeMissingSince,
			check.suspectCount,
			check.jumpSeenAt,
			check.jumpSeenValue,
			check.pageAt,
			heldAlertJson(check.pendingAlert),
			heldAlertJson(check.lostAlert),
			sourceId,
		)
		.run();
}

/** Apaga os avisos perdidos que a conferência diária acabou de contar. O que mudou enquanto isso fica para a próxima. */
export async function clearLostAlerts(db: D1Database, reported: ReadonlyArray<{ sourceId: number; alert: HeldAlert }>): Promise<void> {
	if (reported.length === 0) return;
	await db.batch(
		reported.map(({ sourceId, alert }) =>
			db.prepare('UPDATE sources SET lost_alert_json = NULL WHERE id = ? AND lost_alert_json = ?').bind(sourceId, heldAlertJson(alert)),
		),
	);
}

/** Alertas que dependem do tamanho vigiado. Com outro tamanho, eles valem de novo do zero. */
const SIZE_BOUND_ALERTS = ['target_price', 'low_stock', 'size_missing'] as const;

/**
 * Troca os tamanhos vigiados de uma fonte (o /tamanhos e o botão do aviso de
 * tamanho sumido). O estado conhecido é apagado, então a próxima checagem, marcada
 * para agora, vale como a primeira: grava a linha de base sem avisar, como no
 * /add. Os alertas presos ao tamanho são encerrados, e o `desired_size` do
 * produto acompanha quando a fonte é a única dele.
 */
export async function changeSourceSize(
	db: D1Database,
	source: Pick<Source, 'id' | 'productId'>,
	sizeLabel: string,
	now: number,
): Promise<void> {
	const placeholders = SIZE_BOUND_ALERTS.map(() => '?').join(', ');
	await db.batch([
		db
			.prepare(
				`UPDATE sources SET
				   size_label = ?, price_cents = NULL, pix_price_cents = NULL, list_price_cents = NULL, available = NULL, stock = NULL,
				   size_missing_since = NULL, notify_attempts = 0, pending_alert_json = NULL, next_check_at = ?,
				   anchor_pix_cents = NULL, anchor_card_cents = NULL, my_sizes_json = NULL
				 WHERE id = ?`,
			)
			.bind(sizeLabel, now, source.id),
		db
			.prepare('UPDATE products SET desired_size = ? WHERE id = ? AND (SELECT COUNT(*) FROM sources WHERE product_id = ?) = 1')
			.bind(sizeLabel, source.productId, source.productId),
		db
			.prepare(
				`UPDATE alerts SET cleared_at = ?
				 WHERE subject_type = 'source' AND subject_id = ? AND cleared_at IS NULL AND type IN (${placeholders})`,
			)
			.bind(now, source.id, ...SIZE_BOUND_ALERTS),
	]);
}

export interface CheckFailure {
	outcome: Exclude<Outcome, 'ok'>;
	error: LastError;
	/** Falhas seguidas, já contando esta quando ela conta como falha. */
	failCount: number;
	nextCheckAt: number;
	/** Só na leitura suspeita: quantas seguidas, já contando esta, e os ids novos dela. As outras falhas não mexem no que ela guardou. */
	suspect?: { count: number; variantIds: string | null };
}

/** Grava uma checagem que não deu ok. O último estado conhecido (preços e estoque) continua o mesmo. */
export async function saveCheckFailure(db: D1Database, sourceId: number, failure: CheckFailure, now: number): Promise<void> {
	const { outcome, error, failCount, nextCheckAt, suspect } = failure;
	await db
		.prepare(
			`UPDATE sources SET
			   last_checked_at = ?1, last_outcome = ?2, last_error = ?3, fail_count = ?4, next_check_at = ?5,
			   suspect_count = COALESCE(?6, suspect_count),
			   suspect_variant_ids = CASE WHEN ?6 IS NULL THEN suspect_variant_ids ELSE ?7 END
			 WHERE id = ?8`,
		)
		.bind(now, outcome, JSON.stringify(error), failCount, nextCheckAt, suspect?.count ?? null, suspect?.variantIds ?? null, sourceId)
		.run();
}

/** Fonte vencida, candidata a uma execução do agendador. */
export interface DueSource {
	id: number;
	storeId: number;
	nextCheckAt: number;
	/** A loja reabriu e esta fonte ainda não foi checada depois disso. Na rodada de reabertura, a loja pode ter várias fontes checadas na mesma execução. */
	reopening: boolean;
}

/**
 * Fontes vencidas, da mais atrasada para a menos: ativas, de produto ativo e
 * de loja aberta que não esteja bloqueando o robô. No empate, a de tamanho
 * esgotado vem antes; isso ordena a rodada de reabertura, em que todas as
 * fontes da loja vencem no mesmo instante.
 */
export async function listDueSources(db: D1Database, now: number, limit: number): Promise<DueSource[]> {
	const { results } = await db
		.prepare(
			`SELECT s.id, s.store_id, s.next_check_at,
			   st.status_since > st.created_at AND (s.last_checked_at IS NULL OR s.last_checked_at < st.status_since) AS reopening
			 FROM sources s
			 JOIN products p ON p.id = s.product_id
			 JOIN stores st ON st.id = s.store_id
			 WHERE s.active = 1 AND s.next_check_at <= ?1 AND p.active = 1 AND st.status = 'open'
			   AND (st.blocked_until IS NULL OR st.blocked_until <= ?1)
			 ORDER BY s.next_check_at, CASE WHEN s.available = 0 THEN 0 ELSE 1 END, s.id
			 LIMIT ?2`,
		)
		.bind(now, limit)
		.all<{ id: number; store_id: number; next_check_at: number; reopening: number }>();
	return results.map((row) => ({ id: row.id, storeId: row.store_id, nextCheckAt: row.next_check_at, reopening: row.reopening === 1 }));
}

/** Fontes ativas da loja, de produto ativo. */
export async function listWatchedSources(db: D1Database, storeId: number): Promise<Source[]> {
	const { results } = await db
		.prepare(
			`SELECT s.* FROM sources s JOIN products p ON p.id = s.product_id
			 WHERE s.store_id = ? AND s.active = 1 AND p.active = 1 ORDER BY s.id`,
		)
		.bind(storeId)
		.all<SourceRow>();
	return results.map(toSource);
}

/**
 * A loja está aberta: a suspeita dessas fontes vira `unknown_page`, agora
 * contando como falha. O `last_error` da checagem que levantou a suspeita
 * continua lá (status, URL final e título).
 */
export async function markSuspectsUnknown(
	db: D1Database,
	updates: ReadonlyArray<{ id: number; failCount: number; nextCheckAt: number }>,
): Promise<void> {
	if (updates.length === 0) return;
	await db.batch(
		updates.map((u) =>
			db
				.prepare(
					`UPDATE sources SET last_outcome = 'unknown_page', fail_count = ?, next_check_at = ?
					 WHERE id = ? AND last_outcome = 'store_closed'`,
				)
				.bind(u.failCount, u.nextCheckAt, u.id),
		),
	);
}

/**
 * Reserva fontes antes da busca, adiando o next_check_at delas para `until`.
 * Só reserva quem ainda está vencido em `now`, então duas execuções ao mesmo
 * tempo não pegam a mesma fonte. Devolve os ids reservados, em qualquer ordem.
 */
export async function reserveSources(db: D1Database, ids: readonly number[], now: number, until: number): Promise<number[]> {
	if (ids.length === 0) return [];
	const placeholders = ids.map((_, i) => `?${i + 3}`).join(', ');
	const { results } = await db
		.prepare(
			`UPDATE sources SET next_check_at = ?1
			 WHERE active = 1 AND next_check_at <= ?2 AND id IN (${placeholders})
			 RETURNING id`,
		)
		.bind(until, now, ...ids)
		.all<{ id: number }>();
	return results.map((row) => row.id);
}

/** O JSON de `sources.my_sizes_json`: só na fonte com mais de um tamanho. */
export function mySizesJson(state: Pick<SourceState, 'sizes'>): string | null {
	return state.sizes ? JSON.stringify(state.sizes) : null;
}
