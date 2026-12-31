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

/**
 * Chave da peça na loja em que o caminho inteiro diz qual é a peça. Sem a
 * query: nas lojas atendidas ela escolhe a cor ou o tamanho dentro da mesma página.
 */
export function pathProductKey(productUrl: string): string {
	return new URL(productUrl).pathname.replace(/\/+$/, '').toLowerCase();
}

/** Parâmetros de rastreio que os links compartilhados trazem e que não mudam a página. */
const TRACKING_PARAMS = /^(?:utm_\w+|fbclid|gclid|gbraid|wbraid|srsltid)$/i;

/**
 * URL da peça como ela é guardada: sem o fragmento e sem os parâmetros de
 * rastreio. Os outros parâmetros ficam (`?cor=` escolhe a cor, por exemplo).
 * null se não for um link http(s).
 */
export function cleanProductUrl(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	url.hash = '';
	for (const key of [...url.searchParams.keys()]) {
		if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
	}
	return url.href;
}

/** Pontuação, aspas e fecha-parênteses. O link de uma peça não termina assim. */
const PUNCTUATION = '.,;:!?…\'"’”»)]}>';

/** Anda de trás para a frente: a regex equivalente tenta de novo a cada sinal repetido, e o tempo cresce com o quadrado do texto. */
function trimPunctuation(link: string): string {
	let end = link.length;
	while (end > 0 && PUNCTUATION.includes(link[end - 1])) end--;
	return link.slice(0, end);
}

/**
 * O primeiro link de uma mensagem. Ao compartilhar pelo app da loja, o link
 * costuma vir no meio de um texto. Sem "https://", aceita algo como
 * "www.loja.com.br/produto". A pontuação da frase, grudada no fim do link, sai:
 * com ela, a loja responderia que a peça não existe.
 */
export function findUrlInText(text: string): string | null {
	const withScheme = /https?:\/\/\S+/i.exec(text);
	if (withScheme) return trimPunctuation(withScheme[0]);
	const bare = /(?:^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*)/i.exec(text);
	return bare ? `https://${trimPunctuation(bare[1])}` : null;
}
