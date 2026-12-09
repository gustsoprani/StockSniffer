/** Conferência dos segredos que protegem as rotas (DEV_TOKEN e o secret do webhook). */

/** Segredo curto é recusado, para um valor de exemplo não abrir a rota. */
export const MIN_SECRET_LENGTH = 32;

/**
 * Compara o valor recebido com o esperado em tempo constante. O
 * timingSafeEqual exige entradas do mesmo tamanho, então compara o SHA-256 dos dois.
 */
export async function safeEqual(received: string, expected: string): Promise<boolean> {
	const [a, b] = await Promise.all([sha256(received), sha256(expected)]);
	return crypto.subtle.timingSafeEqual(a, b);
}

function sha256(text: string): Promise<ArrayBuffer> {
	return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
}
