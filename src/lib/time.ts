/** Datas e durações nas mensagens. As datas ficam gravadas em UTC e são exibidas no horário de Brasília. */

const DATE_TIME_PARTS = new Intl.DateTimeFormat('pt-BR', {
	timeZone: 'America/Sao_Paulo',
	day: '2-digit',
	month: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

/**
 * Dia, mês e hora em America/Sao_Paulo.
 *
 * formatDateTime(Date.UTC(2026, 11, 8, 21, 39)) === '08/12 às 18:39'
 */
export function formatDateTime(ms: number): string {
	const parts = Object.fromEntries(DATE_TIME_PARTS.formatToParts(ms).map((p) => [p.type, p.value]));
	return `${parts.day}/${parts.month} às ${parts.hour}:${parts.minute}`;
}

/**
 * O horário, com o dia só quando não é o de `now`, para encaixar numa frase.
 *
 * formatMoment(..., now) === 'às 18:39', ou 'em 07/12 às 18:39'
 */
export function formatMoment(ms: number, now: number): string {
	const dateTime = formatDateTime(ms);
	return formatDate(ms) === formatDate(now) ? dateTime.slice(dateTime.indexOf('às')) : `em ${dateTime}`;
}

/**
 * De quando algo é, com o dia só quando não é o de `now`.
 *
 * formatOrigin(..., now) === 'das 18:39', ou 'de 07/12 às 18:39'
 */
export function formatOrigin(ms: number, now: number): string {
	return formatMoment(ms, now).replace(/^às/, 'das').replace(/^em/, 'de');
}

const DATE_PARTS = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });

/**
 * Dia e mês em America/Sao_Paulo.
 *
 * formatDate(Date.UTC(2026, 11, 8, 2, 0)) === '07/12'
 */
export function formatDate(ms: number): string {
	return DATE_PARTS.format(ms);
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Dia da semana em America/Sao_Paulo, de 0 (domingo) a 6 (sábado), como `Date.getDay()`. */
export function weekdayInSaoPaulo(ms: number): number {
	return WEEKDAYS.indexOf(WEEKDAY.format(ms));
}

const DAY_OF_MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', day: 'numeric' });

/** Dia do mês em America/Sao_Paulo, de 1 a 31. */
export function dayOfMonthInSaoPaulo(ms: number): number {
	return Number(DAY_OF_MONTH.format(ms));
}

/**
 * Duração arredondada para minutos, com no máximo duas unidades.
 *
 * formatDuration(200 * 60_000) === '3 h 20 min'
 */
export function formatDuration(ms: number): string {
	const totalMinutes = Math.max(1, Math.round(ms / 60_000));
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) {
		const dayText = `${days} ${days === 1 ? 'dia' : 'dias'}`;
		return hours > 0 ? `${dayText} e ${hours} h` : dayText;
	}
	if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
	return `${minutes} min`;
}
