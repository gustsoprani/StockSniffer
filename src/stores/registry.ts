import { normalizeDomain } from '../lib/domain';
import type { StoreAdapter } from './types';
import { uoou } from './uoou';

/** Todos os módulos de loja. Loja nova: criar o módulo e acrescentar aqui. */
const ADAPTERS: readonly StoreAdapter[] = [uoou];

export function getAdapter(id: string): StoreAdapter | undefined {
	return ADAPTERS.find((a) => a.id === id);
}

/** Módulo responsável pelo domínio da URL (inclui subdomínios), ou undefined se a loja não é suportada. */
export function findAdapterForUrl(url: string): StoreAdapter | undefined {
	const domain = normalizeDomain(url);
	return ADAPTERS.find((a) => a.domains.some((d) => domain === d || domain.endsWith(`.${d}`)));
}
