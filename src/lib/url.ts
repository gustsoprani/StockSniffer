import { normalizeDomain } from './domain';

/**
 * Forma comparável de uma URL de página: domínio sem "www." e caminho sem barra
 * no fim. Esquema, query e fragmento ficam de fora (http → https, por
 * exemplo, continua sendo a mesma página).
 */
export function comparableUrl(url: string): string {
	const { hostname, pathname } = new URL(url);
	return normalizeDomain(hostname) + pathname.replace(/\/+$/, '');
}

/** As duas URLs levam à mesma página, para fins de detectar redirecionamento. */
export function isSamePage(a: string, b: string): boolean {
	return comparableUrl(a) === comparableUrl(b);
}
