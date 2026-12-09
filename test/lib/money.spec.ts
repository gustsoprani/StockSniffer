import { describe, expect, it } from 'vitest';
import { formatBrl, parseBrl, parsePriceInput } from '../../src/lib/money';

describe('parseBrl', () => {
	it.each([
		['R$ 297,41', 29741],
		['R$ 1.234,56', 123456],
		['R$ 1.000.000,00', 100000000],
		['R$ 349,90', 34990],
		['R$ 0,07', 7],
	])('%s vira %i centavos', (texto, centavos) => {
		expect(parseBrl(texto)).toBe(centavos);
	});

	it('aceita espaço não separável (U+00A0) depois do R$, como vem do HTML e do Intl', () => {
		expect(parseBrl('R$ 282,54')).toBe(28254);
	});

	it('aceita espaços e quebras de linha em volta', () => {
		expect(parseBrl('  R$ 349,90 \n')).toBe(34990);
	});

	it('aceita sem espaço depois do R$, e sem o R$', () => {
		expect(parseBrl('R$0,29')).toBe(29);
		expect(parseBrl('1.234,56')).toBe(123456);
	});

	it('aceita sem separador de milhar', () => {
		expect(parseBrl('R$ 1234,56')).toBe(123456);
	});

	it('aceita valor sem centavos', () => {
		expect(parseBrl('R$ 300')).toBe(30000);
		expect(parseBrl('R$ 1.500')).toBe(150000);
	});

	// 0,29 * 100 em ponto flutuante dá 28.999999999999996.
	it.each([
		['R$ 0,29', 29],
		['R$ 1,13', 113],
		['R$ 4,35', 435],
		['R$ 19,99', 1999],
	])('sem erro de ponto flutuante: %s vira %i', (texto, centavos) => {
		expect(parseBrl(texto)).toBe(centavos);
	});

	it.each([
		[''],
		['R$'],
		['abc'],
		['R$ 12,3'], // centavos com um dígito só
		['R$ 12,345'], // centavos com três dígitos
		['297.41'], // ponto como decimal (formato americano)
		['R$ 1.23,45'], // grupo de milhar com dois dígitos
		['R$ 1,234.56'], // formato americano
		['-R$ 10,00'], // negativo
		['R$ 10,00 R$ 20,00'], // dois valores
		['US$ 10,00'], // outra moeda
	])('recusa %j', (texto) => {
		expect(() => parseBrl(texto)).toThrow();
	});
});

describe('formatBrl', () => {
	it.each([
		[29741, 'R$ 297,41'],
		[123456, 'R$ 1.234,56'],
		[100000000, 'R$ 1.000.000,00'],
		[0, 'R$ 0,00'],
		[7, 'R$ 0,07'],
		[30000, 'R$ 300,00'],
	])('%i centavos vira %s', (centavos, texto) => {
		expect(formatBrl(centavos)).toBe(texto);
	});

	it('usa espaço comum, não o U+00A0 que o Intl coloca', () => {
		expect(formatBrl(29741)).not.toContain(' ');
	});

	it.each([[-100], [12.5], [Number.NaN]])('recusa %d com RangeError', (centavos) => {
		expect(() => formatBrl(centavos)).toThrow(RangeError);
	});

	it.each([0, 1, 29, 99, 100, 29741, 123456, 100000000])('ida e volta: parseBrl(formatBrl(%i)) devolve o mesmo valor', (centavos) => {
		expect(parseBrl(formatBrl(centavos))).toBe(centavos);
	});
});

describe('parsePriceInput', () => {
	it.each([
		['189,90', 18990],
		['189', 18900],
		['189.90', 18990],
		['R$ 189.90', 18990],
		['R$ 1.189,90', 118990],
		[' 0,99 ', 99],
	])('%j vale %i centavos', (text, cents) => {
		expect(parsePriceInput(text)).toBe(cents);
	});

	it.each(['', 'abc', '189,9', '1.189.90', '-10', 'pular'])('%j não é preço', (text) => {
		expect(parsePriceInput(text)).toBeNull();
	});
});
