import { describe, expect, it } from 'vitest';
import {
	countInternalLinks,
	findJsonLdProduct,
	jsonLdBlocks,
	metaContent,
	ogImageUrl,
	pageTitle,
	readBalancedDiv,
	readBalancedJson,
} from '../../src/lib/html';

describe('readBalancedJson', () => {
	it('para no fechamento certo, ignorando chaves dentro de strings', () => {
		const src = 'var x = {"a":"}{","b":[1,{"c":"\\"]"}]}; resto';
		const start = src.indexOf('{');
		expect(JSON.parse(readBalancedJson(src, start))).toEqual({ a: '}{', b: [1, { c: '"]' }] });
	});

	it('lê arrays', () => {
		expect(readBalancedJson('x: [1,[2,3]], y', 3)).toBe('[1,[2,3]]');
	});

	it('falha sem fechamento ou sem { [ na posição', () => {
		expect(() => readBalancedJson('{"a":1', 0)).toThrow(/sem fechamento/);
		expect(() => readBalancedJson('abc', 0)).toThrow(/esperava/);
	});
});

describe('readBalancedDiv', () => {
	it('inclui divs aninhadas e para no fechamento do div de fora', () => {
		const src = '<div id="a"><div><div></div></div><span>x</span></div><div id="b"></div>';
		expect(readBalancedDiv(src, 0)).toBe('<div id="a"><div><div></div></div><span>x</span></div>');
	});
});

describe('JSON-LD', () => {
	it('ignora blocos quebrados', () => {
		const html =
			'<script type="application/ld+json">{quebrado</script><script type="application/ld+json">{"@type":"WebSite"}</script>';
		expect(jsonLdBlocks(html)).toEqual([{ '@type': 'WebSite' }]);
	});

	it('acha Product solto, em array ou dentro de @graph', () => {
		const solto = '<script type="application/ld+json">{"@type":"Product","name":"A"}</script>';
		const array = '<script type="application/ld+json">[{"@type":"WebSite"},{"@type":"Product","name":"B"}]</script>';
		const graph = '<script type="application/ld+json">{"@graph":[{"@type":["Product","Thing"],"name":"C"}]}</script>';
		expect(findJsonLdProduct(solto)?.name).toBe('A');
		expect(findJsonLdProduct(array)?.name).toBe('B');
		expect(findJsonLdProduct(graph)?.name).toBe('C');
		expect(findJsonLdProduct('<script type="application/ld+json">{"@type":"WebSite"}</script>')).toBeNull();
	});
});

describe('pageTitle', () => {
	it('lê o título, sem espaços sobrando', () => {
		expect(pageTitle('<head><title>\n  CALÇA JEANS   Loja Uoou \n</title></head>')).toBe('CALÇA JEANS Loja Uoou');
	});

	it('decodifica entidades nomeadas e numéricas', () => {
		expect(pageTitle('<title>Tom &amp; Jerry &#8211; P&#xE1;gina &quot;x&quot;</title>')).toBe('Tom & Jerry – Página "x"');
	});

	it('mantém entidade desconhecida como está', () => {
		expect(pageTitle('<title>a &foo; b</title>')).toBe('a &foo; b');
	});

	it('null sem <title> ou com título vazio', () => {
		expect(pageTitle('<html></html>')).toBeNull();
		expect(pageTitle('<title>  </title>')).toBeNull();
	});

	it('corta títulos enormes', () => {
		expect(pageTitle(`<title>${'a'.repeat(500)}</title>`)).toHaveLength(200);
	});
});

describe('metaContent', () => {
	const HTML = [
		'<meta charset="utf-8">',
		'<meta name="description" content="Calça jeans">',
		'<meta property="og:image:width" content="1100">',
		`<meta content='https://cdn.example/a.jpg?w=1&amp;h=2' property='og:image' />`,
		'<meta property="og:image" content="https://cdn.example/segunda.jpg">',
	].join('\n');

	it('acha a meta por property ou name, com os atributos em qualquer ordem e as entidades decodificadas', () => {
		expect(metaContent(HTML, 'description')).toBe('Calça jeans');
		expect(metaContent(HTML, 'og:image')).toBe('https://cdn.example/a.jpg?w=1&h=2');
		expect(metaContent(HTML, 'OG:Image')).toBe('https://cdn.example/a.jpg?w=1&h=2');
	});

	it('não confunde data-name com name', () => {
		expect(metaContent('<meta data-name="og:image" content="x">', 'og:image')).toBeNull();
	});

	it('null sem a meta ou com content vazio', () => {
		expect(metaContent(HTML, 'og:title')).toBeNull();
		expect(metaContent('<meta property="og:image" content="  ">', 'og:image')).toBeNull();
		expect(metaContent('<meta property="og:image">', 'og:image')).toBeNull();
	});
});

describe('ogImageUrl', () => {
	const og = (content: string) => `<meta property="og:image" content="${content}">`;

	it('aceita só link http(s) completo', () => {
		expect(ogImageUrl(og('https://cdn.example/tr:w-1100/a.jpg'))).toBe('https://cdn.example/tr:w-1100/a.jpg');
		expect(ogImageUrl(og('http://cdn.example/a.jpg'))).toBe('http://cdn.example/a.jpg');
		expect(ogImageUrl(og('/img/a.jpg'))).toBeNull();
		expect(ogImageUrl(og('data:image/png;base64,AAAA'))).toBeNull();
		expect(ogImageUrl('<html></html>')).toBeNull();
	});
});

describe('countInternalLinks', () => {
	const HOME = 'https://www.loja.com.br/';
	const count = (html: string) => countInternalLinks(html, HOME, 'loja.com.br');

	it('conta links relativos, absolutos e de subdomínio, sem repetir a mesma página', () => {
		const html = `
			<a href="/calcas">Calças</a>
			<a class="menu" href='/calcas/'>Calças de novo</a>
			<a href="/calcas?page=2">Página 2</a>
			<a href="https://loja.com.br/camisetas">Camisetas</a>
			<a href="https://blog.loja.com.br/post">Blog</a>
			<A HREF="/bermudas">Bermudas</A>`;
		expect(count(html)).toBe(4);
	});

	it('ignora links externos, âncoras, javascript, mailto, tel e href vazio ou quebrado', () => {
		const html = `
			<a href="https://instagram.com/loja">Instagram</a>
			<a href="https://outraloja.com.br/x">Outra</a>
			<a href="https://loja.com.br.golpe.com/x">Parecido</a>
			<a href="#topo">Topo</a>
			<a href="javascript:void(0)">Menu</a>
			<a href="mailto:contato@loja.com.br">E-mail</a>
			<a href="tel:+5527999999999">Telefone</a>
			<a href="">Vazio</a>
			<a href="http://[quebrado">Quebrado</a>
			<a name="sem-href">Sem href</a>`;
		expect(count(html)).toBe(0);
	});
});
