import crypto from 'node:crypto';
import http from 'node:http';
import { verifyHealthProof } from '../src/localAuth.js';

function readHealthJson(port, path, agent, maxBytes, headers) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, agent, headers }, (response) => {
      const chunks = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) request.destroy(new Error('Bridge health response exceeds the size limit.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw new Error('Bridge health endpoint did not succeed.');
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('Bridge health probe timed out.')), 1000);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
  });
}

/**
 * Verifies listener identity before optionally reading its authenticated status, or with
 * `diagnostics` its resource report, which lists every turn and so may be larger.
 */
export async function probeBridge(auth, port, { status = false, diagnostics = false } = {}) {
  status ||= diagnostics;
  const challenge = crypto.randomBytes(32).toString('hex');
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const scope = status ? '&scope=doctor' : '';
    const proof = await readHealthJson(port, `/health?challenge=${challenge}${scope}`, agent, 4096);
    if (!status || !verifyHealthProof(auth, challenge, port, proof, 'doctor')) {
      if (!verifyHealthProof(auth, challenge, port, proof)) throw new Error('Listener identity does not match this bridge installation.');
      return null; // Legacy status reloads model routes, so only prove listener identity.
    }
    // Keep the authenticated request on the connection that supplied the proof.
    // Never send the bearer capability to a replacement listener after a close.
    agent.createConnection = (_options, callback) => callback(new Error('Verified bridge connection closed.'));
    if (diagnostics) return await readHealthJson(port, `/${auth.token}/health`, agent, 512 * 1024, { 'x-codexbridge-health-diagnostics': '1' });
    return await readHealthJson(port, `/${auth.token}/health`, agent, 4096, { 'x-codexbridge-health-snapshot': '1' });
  } finally {
    agent.destroy();
  }
}
