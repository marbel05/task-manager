import http from 'node:http';

/**
 * Starts an HTTP server and resolves only when it is really listening.
 * Rejects when the port cannot be bound (for example EADDRINUSE).
 */
export function listen(app, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);

    server.once('error', reject);
    server.once('listening', () => {
      server.off('error', reject);
      resolve(server);
    });

    server.listen(port);
  });
}
