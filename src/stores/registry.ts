import type { StoreAdapter } from './types';
import { lojaintegrada } from './lojaintegrada';
import { nuvemshop } from './nuvemshop';
import { shopify } from './shopify';
import { uoou } from './uoou';

/** Todos os módulos de loja. Loja nova: criar o módulo e acrescentar aqui. */
const ADAPTERS: readonly StoreAdapter[] = [uoou, nuvemshop, shopify, lojaintegrada];

export function getAdapter(id: string): StoreAdapter | undefined {
	return ADAPTERS.find((a) => a.id === id);
}

/** Módulo que reconhece a plataforma pela página, para uma loja de domínio desconhecido. */
export function detectAdapter(html: string): StoreAdapter | undefined {
	return ADAPTERS.find((a) => a.detect?.(html));
}
