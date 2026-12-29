import { describe, expect, it } from 'vitest';
import { formatAmount, formatBrl, parseBrl, parsePriceInput } from '../../src/lib/money';

describe('parseBrl', () => {
	it.each([
		['R$ 213,47', 21347],
		['R$ 1.234,56', 123456],
		['R$ 1.000.000,00', 100000000],
		['R$ 235,30', 23530],
		['R$ 0,07', 7],
	])('%s vira %i centavos', (input, expected) => {
		expect(parseBrl(input)).toBe(expected);
	});

	it('aceita espaço não separável (U+00A0) depois do R$, como vem do HTML e do Intl', () => {
		expect(parseBrl('R$ 148,63')).toBe(14863);
	});

	it('aceita espaços e quebras de linha em volta', () => {
		expect(parseBrl('  R$ 235,30 \n')).toBe(23530);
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
	])('sem erro de ponto flutuante: %s vira %i', (input, expected) => {
		expect(parseBrl(input)).toBe(expected);
	});

	it.each([
		[''],
		['R$'],
		['abc'],
		['R$ 12,3'], // centavos com um dígito só
		['R$ 12,345'], // centavos com três dígitos
		['213.47'], // ponto como decimal (formato americano)
		['R$ 1.23,45'], // grupo de milhar com dois dígitos
		['R$ 1,234.56'], // formato americano
		['-R$ 10,00'], // negativo
		['R$ 10,00 R$ 20,00'], // dois valores
		['US$ 10,00'], // outra moeda
	])('recusa %j', (input) => {
		expect(() => parseBrl(input)).toThrow();
	});
});

describe('formatBrl', () => {
	it.each([
		[21347, 'R$ 213,47'],
		[123456, 'R$ 1.234,56'],
		[100000000, 'R$ 1.000.000,00'],
		[0, 'R$ 0,00'],
		[7, 'R$ 0,07'],
		[30000, 'R$ 300,00'],
	])('%i centavos vira %s', (expected, input) => {
		expect(formatBrl(expected)).toBe(input);
	});

	it('usa espaço comum, não o U+00A0 que o Intl coloca', () => {
		expect(formatBrl(21347)).not.toContain(' ');
	});

	it.each([[-100], [12.5], [Number.NaN]])('recusa %d com RangeError', (expected) => {
		expect(() => formatBrl(expected)).toThrow(RangeError);
	});

	it.each([0, 1, 29, 99, 100, 21347, 123456, 100000000])('ida e volta: parseBrl(formatBrl(%i)) devolve o mesmo valor', (expected) => {
		expect(parseBrl(formatBrl(expected))).toBe(expected);
	});
});

describe('formatAmount', () => {
	it('é o formatBrl sem o "R$"', () => {
		expect(formatAmount(123456)).toBe('1.234,56');
		expect(() => formatAmount(-1)).toThrow(RangeError);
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
