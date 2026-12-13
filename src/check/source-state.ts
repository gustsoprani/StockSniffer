import { SNAPSHOT_MAX_AGE_MS } from '../config';
import type { Snapshot, SourceState } from '../db/types';
import type { ProductSnapshot, SizeState } from '../stores/types';

/** O tamanho com este rótulo, sem diferenciar maiúsculas nem espaços nas pontas. */
export function findSize(sizes: SizeState[], label: string): SizeState | undefined {
	const wanted = label.trim().toUpperCase();
	return sizes.find((s) => s.label.trim().toUpperCase() === wanted);
}

/** Estado da fonte a partir da página. Tamanho que não aparece na página conta como esgotado. */
export function toSourceState(snapshot: ProductSnapshot, sizeLabel: string): SourceState {
	const size = findSize(snapshot.sizes, sizeLabel);
	const prices = size?.priceCents !== undefined ? size : snapshot;
	return {
		priceCents: prices.priceCents ?? snapshot.priceCents,
		pixPriceCents: prices.pixPriceCents ?? null,
		listPriceCents: prices.listPriceCents ?? null,
		available: size?.available ?? false,
		stock: size?.stock ?? null,
	};
}

/**
 * Diz se a checagem vira uma linha em `snapshots`, comparando com o último
 * registro da fonte (`previous`, nulo na primeira checagem). Grava quando muda
 * um preço ou o meu tamanho, e uma vez por dia mesmo sem mudança, para o
 * histórico. O estoque dos outros tamanhos fica de fora de propósito: com ele,
 * cada venda de qualquer tamanho viraria uma linha.
 */
export function shouldRecordSnapshot(previous: Snapshot | null, current: SourceState, now: number): boolean {
	if (!previous || now - previous.checkedAt >= SNAPSHOT_MAX_AGE_MS) return true;
	return (
		previous.priceCents !== current.priceCents ||
		previous.pixPriceCents !== current.pixPriceCents ||
		previous.listPriceCents !== current.listPriceCents ||
		previous.available !== current.available ||
		previous.stock !== current.stock
	);
}
