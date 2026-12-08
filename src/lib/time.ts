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
