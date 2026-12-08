/**
 * Escolhe até `limit` fontes, na ordem recebida. Cada loja recebe no máximo uma
 * visita por execução, a não ser na rodada de reabertura (`reopening`), e as
 * lojas em `busy` (a home delas é checada nesta execução) ficam de fora.
 */
export function pickSources<T extends { storeId: number; reopening?: boolean }>(
	candidates: readonly T[],
	limit: number,
	busy: ReadonlySet<number> = new Set(),
): T[] {
	const visited = new Set<number>();
	const picked: T[] = [];
	for (const candidate of candidates) {
		if (picked.length >= limit) break;
		if (busy.has(candidate.storeId)) continue;
		if (visited.has(candidate.storeId) && !candidate.reopening) continue;
		visited.add(candidate.storeId);
		picked.push(candidate);
	}
	return picked;
}
