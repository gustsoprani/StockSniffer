import { describe, expect, it } from 'vitest';
import {
	dayOfMonthInSaoPaulo,
	formatDate,
	formatDateTime,
	formatDuration,
	formatMoment,
	formatOrigin,
	weekdayInSaoPaulo,
} from '../../src/lib/time';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe('formatDateTime', () => {
	it('mostra no horário de Brasília, que é UTC-3', () => {
		expect(formatDateTime(Date.UTC(2026, 11, 8, 21, 39))).toBe('08/12 às 18:39');
	});

	it('vira o dia pelo horário de Brasília', () => {
		expect(formatDateTime(Date.UTC(2026, 11, 9, 2, 5))).toBe('08/12 às 23:05');
		expect(formatDateTime(Date.UTC(2026, 11, 9, 3, 0))).toBe('09/12 às 00:00');
	});
});

describe('formatDate', () => {
	it('dia e mês no horário de Brasília', () => {
		expect(formatDate(Date.UTC(2026, 11, 8, 21, 39))).toBe('08/12');
		// 02:00 UTC ainda é o dia anterior em Brasília.
		expect(formatDate(Date.UTC(2026, 11, 8, 2, 0))).toBe('07/12');
	});
});

describe('formatMoment', () => {
	const now = Date.UTC(2026, 11, 8, 21, 39);

	it('no mesmo dia de Brasília, só a hora', () => {
		expect(formatMoment(now - HOUR, now)).toBe('às 17:39');
		// 02:00 UTC do dia 9 ainda é dia 8 em Brasília.
		expect(formatMoment(Date.UTC(2026, 11, 9, 2, 0), now)).toBe('às 23:00');
	});

	it('em outro dia, com a data', () => {
		expect(formatMoment(Date.UTC(2026, 11, 9, 3, 0), now)).toBe('em 09/12 às 00:00');
		expect(formatMoment(now - 24 * HOUR, now)).toBe('em 07/12 às 18:39');
	});
});

describe('formatOrigin', () => {
	it('de quando é: a hora, com o dia só quando não é hoje', () => {
		const now = Date.UTC(2026, 11, 8, 21, 39);
		expect(formatOrigin(now - HOUR, now)).toBe('das 17:39');
		expect(formatOrigin(now - 24 * HOUR, now)).toBe('de 07/12 às 18:39');
	});
});

describe('weekdayInSaoPaulo', () => {
	it('dia da semana em Brasília, de 0 (domingo) a 6 (sábado)', () => {
		// 30/11/2026 foi uma segunda.
		expect(weekdayInSaoPaulo(Date.UTC(2026, 10, 30, 12, 0))).toBe(1);
		expect(weekdayInSaoPaulo(Date.UTC(2026, 11, 6, 12, 0))).toBe(0);
	});

	it('segue o dia de Brasília perto da meia-noite UTC', () => {
		// Terça 01/12 às 01:00 UTC ainda é segunda 30/11 às 22:00 em Brasília.
		expect(weekdayInSaoPaulo(Date.UTC(2026, 11, 1, 1, 0))).toBe(1);
	});
});

describe('dayOfMonthInSaoPaulo', () => {
	it('dia do mês em Brasília, também perto da meia-noite UTC', () => {
		expect(dayOfMonthInSaoPaulo(Date.UTC(2027, 0, 4, 12, 0))).toBe(4);
		expect(dayOfMonthInSaoPaulo(Date.UTC(2027, 0, 1, 2, 0))).toBe(31);
	});
});

describe('formatDuration', () => {
	it.each([
		[30 * 1000, '1 min'],
		[45 * MINUTE, '45 min'],
		[3 * HOUR, '3 h'],
		[3 * HOUR + 20 * MINUTE, '3 h 20 min'],
		[24 * HOUR, '1 dia'],
		[2 * 24 * HOUR + 5 * HOUR + 40 * MINUTE, '2 dias e 5 h'],
	])('%i ms vira "%s"', (ms, text) => {
		expect(formatDuration(ms)).toBe(text);
	});
});
