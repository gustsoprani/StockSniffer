import { SNAPSHOT_MAX_AGE_MS } from '../config';
import type { SizeReading, Snapshot, SourceState } from '../db/types';
import { sameSizeLabel, splitSizeLabel } from '../lib/size-label';
import type { ProductSnapshot, SizeState } from '../stores/types';

/** O tamanho com este rótulo, sem diferenciar maiúsculas nem espaços nas pontas. */
export function findSize(sizes: SizeState[], label: string): SizeState | undefined {
	return sizes.find((s) => sameSizeLabel(s.label, label));
}

/**
 * Estado da fonte a partir da página. Tamanho que não aparece na página conta
 * como esgotado. Com mais de um tamanho, qualquer um serve: a fonte está
 * disponível se um deles estiver, o estoque é o maior entre os que dá para
 * comprar e o preço é o do mais barato deles (com preço por tamanho). Com a soma
 * dos estoques, duas unidades de cada tamanho não contariam como estoque baixo.
 */
export function toSourceState(snapshot: ProductSnapshot, sizeLabel: string): SourceState {
	const labels = splitSizeLabel(sizeLabel);
	const mine = labels.map((label) => findSize(snapshot.sizes, label)).filter((s): s is SizeState => s !== undefined);
	const inStock = mine.filter((s) => s.available);
	const pool = inStock.length > 0 ? inStock : mine;

	const priced = pool.filter((s) => s.priceCents !== undefined);
	const prices = priced.length > 0 ? priced.reduce((a, b) => (b.priceCents! < a.priceCents! ? b : a)) : snapshot;
	const counted = pool.length > 0 && pool.every((s) => s.stock !== undefined);
	const state: SourceState = {
		priceCents: prices.priceCents ?? snapshot.priceCents,
		pixPriceCents: prices.pixPriceCents ?? null,
		listPriceCents: prices.listPriceCents ?? null,
		available: inStock.length > 0,
		stock: counted ? Math.max(...pool.map((s) => s.stock ?? 0)) : null,
	};
	if (labels.length > 1) {
		state.availableSizes = inStock.map((s) => s.label);
		state.sizes = mySizeReadings(snapshot.sizes, sizeLabel);
	}
	return state;
}

/**
 * Cada um dos meus tamanhos, na ordem escolhida, com o rótulo da página.
 * Tamanho que não aparece na página conta como esgotado, como no resto da fonte.
 */
export function mySizeReadings(sizes: SizeState[], sizeLabel: string): SizeReading[] {
	return splitSizeLabel(sizeLabel).map((label) => {
		const size = findSize(sizes, label);
		return size ? { label: size.label, available: size.available, stock: size.stock ?? null } : { label, available: false, stock: null };
	});
}

/**
 * Quais dos meus tamanhos não aparecem na página. Os módulos leem também os
 * tamanhos esgotados, então um rótulo que falta foi trocado ou saiu da grade.
 */
export function missingSizeLabels(sizes: SizeState[], sizeLabel: string): string[] {
	return splitSizeLabel(sizeLabel).filter((label) => findSize(sizes, label) === undefined);
}

/** Quais dos meus tamanhos dá para comprar, com o rótulo da página. */
export function availableSizeLabels(sizes: SizeState[], sizeLabel: string): string[] {
	return splitSizeLabel(sizeLabel)
		.map((label) => findSize(sizes, label))
		.filter((s): s is SizeState => s !== undefined && s.available)
		.map((s) => s.label);
}

/**
 * O registro do histórico visto pelos tamanhos de hoje. A linha guarda o estado
 * dos tamanhos vigiados na época e a grade inteira; depois de uma troca de
 * tamanhos, vale a grade. Se nenhum dos de hoje estava nela, fica como foi gravado.
 */
export function snapshotForSizes(snapshot: Snapshot, sizeLabel: string): Snapshot {
	if (splitSizeLabel(sizeLabel).every((label) => findSize(snapshot.sizes, label) === undefined)) return snapshot;
	const { sizes, priceCents, pixPriceCents, listPriceCents } = snapshot;
	const page = { title: '', sizes, priceCents, pixPriceCents: pixPriceCents ?? undefined, listPriceCents: listPriceCents ?? undefined };
	const state = toSourceState(page, sizeLabel);
	return {
		...snapshot,
		priceCents: state.priceCents,
		pixPriceCents: state.pixPriceCents,
		listPriceCents: state.listPriceCents,
		available: state.available,
		stock: state.stock,
	};
}

/**
 * Diz se a checagem vira uma linha em `snapshots`, comparando com o último
 * registro da fonte (`previous`, nulo na primeira checagem). Grava quando muda
 * um preço ou um dos meus tamanhos, e uma vez por dia mesmo sem mudança, para o
 * histórico. O estoque dos outros tamanhos fica de fora de propósito: com ele,
 * cada venda de qualquer tamanho viraria uma linha.
 */
export function shouldRecordSnapshot(
	previous: Snapshot | null,
	current: SourceState,
	now: number,
	/** Fonte com vários tamanhos: cada um deles no `previous`. Mudou um, grava (v2.12: o estoque também). */
	previousSizes?: readonly SizeReading[] | null,
): boolean {
	if (!previous || now - previous.checkedAt >= SNAPSHOT_MAX_AGE_MS) return true;
	if (previousSizes && current.sizes && !sameReadings(previousSizes, current.sizes)) return true;
	return (
		previous.priceCents !== current.priceCents ||
		previous.pixPriceCents !== current.pixPriceCents ||
		previous.listPriceCents !== current.listPriceCents ||
		previous.available !== current.available ||
		previous.stock !== current.stock
	);
}

function sameReadings(a: readonly SizeReading[], b: readonly SizeReading[]): boolean {
	return a.length === b.length && a.every((s, i) => s.label === b[i].label && s.available === b[i].available && s.stock === b[i].stock);
}
