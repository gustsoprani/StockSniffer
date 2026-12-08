/** Home sintética: o título e `links` links internos distintos, mais alguns que não contam. */
export function homeHtml(links: number, title = 'Loja Exemplo'): string {
	const internal = Array.from({ length: links }, (_, i) => `<a href="/categoria-${i}">Categoria ${i}</a>`);
	return [
		`<html><head><title>${title}</title></head><body>`,
		'<a href="https://instagram.com/lojaexemplo">Instagram</a>',
		'<a href="#topo">Topo</a>',
		...internal,
		'</body></html>',
	].join('\n');
}
