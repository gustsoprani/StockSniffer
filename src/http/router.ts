/**
 * Roteamento HTTP do Worker. São poucas rotas (healthcheck e, depois, o
 * webhook do Telegram), então um switch simples basta e evita dependência.
 */
export async function handleRequest(request: Request, _env: Env): Promise<Response> {
	const url = new URL(request.url);

	if (request.method === 'GET' && url.pathname === '/health') {
		return Response.json({ ok: true });
	}

	return new Response('Not Found', { status: 404 });
}
