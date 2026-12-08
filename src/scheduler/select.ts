/** Escolhe até `limit` fontes, na ordem recebida, sem repetir loja: cada loja recebe no máximo uma visita por execução. */
export function pickSources<T extends { storeId: number }>(candidates: readonly T[], limit: number): T[] {
	const stores = new Set<number>();
	const picked: T[] = [];
	for (const candidate of candidates) {
		if (picked.length === limit) break;
		if (stores.has(candidate.storeId)) continue;
		stores.add(candidate.storeId);
		picked.push(candidate);
	}
	return picked;
}
