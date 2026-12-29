/**
 * Dinheiro em reais. Todo valor do projeto é guardado em centavos inteiros, e
 * estas funções só fazem conta de inteiros: com ponto flutuante,
 * 0.29 * 100 dá 28.999999999999996.
 */

/**
 * Converte um valor em reais, escrito como nas lojas, para centavos.
 *
 * parseBrl('R$ 1.234,56') === 123456
 * parseBrl('R$ 0,29') === 29
 *
 * Lança erro quando o texto não é um valor em reais válido.
 */
export function parseBrl(text: string): number {
	const match = BRL_PATTERN.exec(text.trim());
	if (!match) throw new Error(`valor em reais inválido: ${JSON.stringify(text)}`);

	const wholePart = Number(match[1].replaceAll('.', ''));
	const centsPart = Number(match[2] ?? '0');
	return wholePart * 100 + centsPart;
}

/**
 * Valor digitado no bot. Como o parseBrl, mas aceita "189.90": no celular é
 * fácil digitar ponto no lugar da vírgula. null quando não é um valor válido.
 */
export function parsePriceInput(text: string): number | null {
	const normalized = text.trim().replace(/^(R\$\s*)?(\d+)\.(\d{2})$/, '$1$2,$3');
	try {
		return parseBrl(normalized);
	} catch {
		return null;
	}
}

/** "R$" opcional, reais com ou sem ponto de milhar (grupo 1) e ",dd" opcional (grupo 2). */
const BRL_PATTERN = /^(?:R\$)?\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/;

/**
 * Formata centavos em reais, com espaço comum depois do "R$".
 *
 * formatBrl(123456) === 'R$ 1.234,56'
 *
 * Lança RangeError para valor negativo ou que não seja inteiro.
 */
export function formatBrl(cents: number): string {
	return `R$ ${formatAmount(cents)}`;
}

/** O valor sem o "R$", para onde falta espaço: `1.234,56`. Recusa os mesmos valores que o formatBrl. */
export function formatAmount(cents: number): string {
	if (!Number.isInteger(cents) || cents < 0) {
		throw new RangeError(`centavos devem ser um inteiro >= 0 (recebeu ${cents})`);
	}

	const wholeText = THOUSANDS_FORMAT.format(Math.floor(cents / 100));
	const centsText = String(cents % 100).padStart(2, '0');
	return `${wholeText},${centsText}`;
}

/**
 * Só os pontos de milhar da parte dos reais. O estilo "currency" do Intl não
 * serve: ele põe um U+00A0 depois do "R$" e trabalha com ponto flutuante.
 */
const THOUSANDS_FORMAT = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
