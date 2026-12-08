// Gera uma fixture reduzida de uma página de produto Uoou.
//
// Uso: node scripts/reduce-uoou-fixture.mjs <html-completo> <saida>
//
// Mantém só os blocos que o parser lê, mais um card de outro produto (com o
// próprio preço "De:"), para os testes provarem que o parser não lê preço fora
// do produto. Tira as avaliações (têm nomes de clientes) e encurta a descrição.
// O HTML completo fica em test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('uso: node scripts/reduce-uoou-fixture.mjs <html-completo> <saida>');
	process.exit(1);
}
const html = readFileSync(input, 'utf8');

/** Índice do fechamento do colchete/chave que abre em `start`, respeitando strings JSON. */
function matchBracket(src, start) {
	const open = src[start];
	const close = open === '[' ? ']' : '}';
	let depth = 0;
	let inString = false;
	for (let i = start; i < src.length; i++) {
		const c = src[i];
		if (inString) {
			if (c === '\\') i++;
			else if (c === '"') inString = false;
			continue;
		}
		if (c === '"') inString = true;
		else if (c === open) depth++;
		else if (c === close && --depth === 0) return i;
	}
	throw new Error(`colchete sem fechamento em ${start}`);
}

/** O <div> que abre em `start`, até o </div> correspondente. */
function balancedDiv(src, start) {
	const re = /<div\b|<\/div>/g;
	re.lastIndex = start;
	let depth = 0;
	let m;
	while ((m = re.exec(src))) {
		depth += m[0] === '</div>' ? -1 : 1;
		if (depth === 0) return src.slice(start, m.index + 6);
	}
	throw new Error(`div sem fechamento em ${start}`);
}

const parts = [];
const reviewAuthors = new Set();

// Título.
parts.push(/<title>[\s\S]*?<\/title>/.exec(html)[0]);

// Foto principal, para os alertas.
const ogImage = /<meta\b[^>]*property="og:image"[^>]*>/.exec(html);
if (ogImage) parts.push(ogImage[0]);

// JSON-LD Product, sem avaliações e com descrição curta.
for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
	const data = JSON.parse(m[1]);
	if (data['@type'] !== 'Product') continue;
	for (const r of data.review ?? []) if (r?.author?.name) reviewAuthors.add(r.author.name);
	delete data.review;
	if (typeof data.description === 'string') data.description = data.description.slice(0, 80);
	parts.push(`<script type="application/ld+json">\n${JSON.stringify(data, null, 2)}\n</script>`);
}

// Card de outro produto (vitrine de relacionados), antes dos blocos do produto.
const card = html.indexOf('<div class="price"><div class="box-price-of">');
if (card >= 0) parts.push(`<!-- card de outro produto -->\n${balancedDiv(html, card)}`);

// Slots de preço e de pagamento, por variante. O data-content (tabela de parcelas) sai.
const slots = [...html.matchAll(/<div slot="\d+" data-priceable-type="variant">/g)];
if (slots.length) {
	parts.push('<!-- slots do produto -->');
	for (const s of slots) parts.push(balancedDiv(html, s.index).replace(/ data-content='[^']*'/g, ''));
}

// Estoque por variante.
parts.push(balancedDiv(html, html.lastIndexOf('<div', html.indexOf('id="product-variants"'))));

// window.productInfo e o objeto de opções do seletor.
const pi = html.indexOf('window.productInfo = ');
const piStart = html.indexOf('{', pi);
const sel = html.indexOf("el:'#option-selector'");
const selStart = html.lastIndexOf('var selector = new Vue({', sel);
const optsStart = html.indexOf('[', html.indexOf('options:', sel));
const optsEnd = matchBracket(html, optsStart);
parts.push(
	[
		'<script type="text/javascript">',
		`window.productInfo = ${html.slice(piStart, matchBracket(html, piStart) + 1)};`,
		`${html.slice(selStart, sel)}el:'#option-selector', data: { options: ${html.slice(optsStart, optsEnd + 1)} } });`,
		'</script>',
	].join('\n'),
);

// Nomes que aparecem nas avaliações em HTML.
for (const m of html.matchAll(/class="review-item-user"[\s\S]{0,600}?<strong[^>]*>([^<]{2,60})<\/strong>/g)) reviewAuthors.add(m[1].trim());

const out = `<!doctype html>\n<!-- Fixture reduzida gerada por scripts/reduce-uoou-fixture.mjs a partir de ${input.split(/[\\/]/).pop()} -->\n<html><head>\n${parts.join('\n')}\n</head><body></body></html>\n`;

const leaked = [...reviewAuthors].filter((name) => out.includes(name));
if (leaked.length) {
	console.error('nomes de clientes na saída:', leaked);
	process.exit(1);
}
writeFileSync(output, out);
console.log(`${output}: ${out.length} bytes (era ${html.length}); ${slots.length} slots; ${reviewAuthors.size} nomes verificados`);
