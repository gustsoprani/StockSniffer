/**
 * Conversa de várias etapas no bot: o que ele está esperando na próxima
 * mensagem de texto. Uma linha por chat, que expira sozinha.
 */
import type { ProductSnapshot, SizeState } from '../stores/types';

/** Peça lida na prévia do /add, guardada enquanto o cadastro não termina. */
export interface AddDraft {
	/** Marca da conversa, que vai nos botões: o botão de um cadastro antigo não vale para o atual. */
	token: string;
	url: string;
	/** Domínio normalizado da loja. */
	domain: string;
	adapterId: string;
	/** Nome da loja, usado se ela ainda não existir no banco. */
	storeName: string;
	snapshot: ProductSnapshot;
	/** Não deu para conferir se o preço está em real. */
	currencyUnverified?: true;
	/** Quando a página foi lida. A prévia vale como a primeira checagem da fonte. */
	checkedAt: number;
}

/** Tamanho que dá para escolher na troca. `missing`: é vigiado, mas não estava na última leitura da página. */
export interface SizeOption extends SizeState {
	missing?: boolean;
}

/** O que o bot espera. */
export type PendingAction =
	| { kind: 'target_price'; productId: number }
	/** O /add veio sem o link. */
	| { kind: 'add_url' }
	/** `selected`: índices dos tamanhos já marcados na prévia. */
	| { kind: 'add_size'; draft: AddDraft; selected: number[] }
	| { kind: 'add_target'; draft: AddDraft; sizeLabel: string }
	/** Troca dos tamanhos de uma fonte. `token` e `selected` valem como no /add. */
	| { kind: 'change_sizes'; token: string; sourceId: number; sizes: SizeOption[]; selected: number[] };

interface PendingRow {
	kind: string;
	payload_json: string;
	expires_at: number;
}

/** Grava o que o bot espera, no lugar do que houver. */
export async function setPendingAction(
	db: D1Database,
	chatId: string,
	action: PendingAction,
	expiresAt: number,
	now: number,
): Promise<void> {
	const { kind, ...payload } = action;
	await db
		.prepare(
			`INSERT INTO pending_actions (chat_id, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (chat_id) DO UPDATE SET
			   kind = excluded.kind, payload_json = excluded.payload_json, expires_at = excluded.expires_at, created_at = excluded.created_at`,
		)
		.bind(chatId, kind, JSON.stringify(payload), expiresAt, now)
		.run();
}

/** O que o bot espera agora; null se nada, se expirou ou se é de um tipo ou formato que esta versão não conhece. */
export async function getPendingAction(db: D1Database, chatId: string, now: number): Promise<PendingAction | null> {
	const row = await db
		.prepare('SELECT kind, payload_json, expires_at FROM pending_actions WHERE chat_id = ?')
		.bind(chatId)
		.first<PendingRow>();
	if (!row || row.expires_at <= now) return null;
	return toAction(row.kind, JSON.parse(row.payload_json) as Record<string, unknown>);
}

function toAction(kind: string, payload: Record<string, unknown>): PendingAction | null {
	switch (kind) {
		case 'target_price':
			return typeof payload.productId === 'number' ? { kind, productId: payload.productId } : null;
		case 'add_url':
			return { kind };
		case 'add_size':
			return isAddDraft(payload.draft) ? { kind, draft: payload.draft, selected: toIndices(payload.selected) } : null;
		case 'change_sizes': {
			const { token, sourceId, sizes } = payload;
			if (typeof token !== 'string' || typeof sourceId !== 'number' || !Array.isArray(sizes)) return null;
			return { kind, token, sourceId, sizes: sizes as SizeOption[], selected: toIndices(payload.selected) };
		}
		case 'add_target':
			return isAddDraft(payload.draft) && typeof payload.sizeLabel === 'string'
				? { kind, draft: payload.draft, sizeLabel: payload.sizeLabel }
				: null;
		default:
			return null;
	}
}

function toIndices(value: unknown): number[] {
	return Array.isArray(value) ? value.filter(Number.isInteger) : [];
}

/** O payload é gravado pelo próprio bot. A conferência só descarta o formato de uma versão anterior. */
function isAddDraft(value: unknown): value is AddDraft {
	if (!isRecord(value) || !isRecord(value.snapshot)) return false;
	const { snapshot } = value;
	return (
		typeof value.token === 'string' &&
		typeof value.url === 'string' &&
		typeof value.domain === 'string' &&
		typeof value.adapterId === 'string' &&
		typeof value.storeName === 'string' &&
		typeof value.checkedAt === 'number' &&
		typeof snapshot.title === 'string' &&
		typeof snapshot.priceCents === 'number' &&
		Array.isArray(snapshot.sizes)
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Esquece o que o bot esperava. Devolve true se havia algo ainda válido. */
export async function clearPendingAction(db: D1Database, chatId: string, now: number): Promise<boolean> {
	const result = await db
		.prepare('DELETE FROM pending_actions WHERE chat_id = ? RETURNING expires_at')
		.bind(chatId)
		.all<{ expires_at: number }>();
	return result.results.some((row) => row.expires_at > now);
}
