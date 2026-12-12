/**
 * Normaliza o domínio de uma loja: minúsculas e sem "www." no começo.
 * Aceita um hostname ou uma URL completa.
 */
export function normalizeDomain(hostOrUrl: string): string {
	const host = hostOrUrl.includes('://') ? new URL(hostOrUrl).hostname : hostOrUrl;
	return host
		.trim()
		.toLowerCase()
		.replace(/^www\./, '');
}
