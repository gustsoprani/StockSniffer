/** Valores ajustáveis do monitor, num lugar só. */

/** Tempo máximo de uma busca, contando os redirecionamentos e o download do HTML. */
export const FETCH_TIMEOUT_MS = 15_000;

/** Redirecionamentos seguidos por busca. Cada salto é um fetch e conta no limite de 50 por execução do Worker. */
export const MAX_REDIRECTS = 5;

/**
 * User-Agent de um Chrome comum no Windows. O fetch do Worker não manda
 * User-Agent nenhum, e algumas lojas recusam requisição sem ele. Vale
 * atualizar a versão de vez em quando.
 */
export const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

/** Sem nenhuma mudança, a fonte ganha um snapshot quando o último tem esta idade, para o histórico ter um ponto por dia. */
export const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
