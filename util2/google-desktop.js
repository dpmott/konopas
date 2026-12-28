'use strict';

const { createHash, randomBytes } = require('crypto');
const { promises: fs } = require('fs');
const { createServer } = require('http');
const os = require('os');
const path = require('path');
const { OAuth2Client } = require('google-auth-library');

const scope = 'https://www.googleapis.com/auth/drive.file';
const configHome = process.platform === 'win32'
  ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const configDir = path.join(configHome, 'konopas');
const readOptional = file => fs.readFile(file, 'utf8').catch(err => {
  if (err.code !== 'ENOENT') throw err;
});

function consent(client, fileIds) {
  return new Promise((resolve, reject) => {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    let redirectUri;
    let accepted = false;
    const server = createServer((req, res) => {
      res.setHeader('Connection', 'close');
      const queryStart = req.url.indexOf('?');
      const route = queryStart === -1 ? req.url : req.url.slice(0, queryStart);
      const query = new URLSearchParams(queryStart === -1 ? '' : req.url.slice(queryStart + 1));
      if (req.method !== 'GET' || route !== '/oauth2callback' ||
          query.get('state') !== state || accepted) {
        res.writeHead(400).end('Unexpected authorization response.');
        return;
      }
      accepted = true;
      const code = query.get('code');
      const picked = new Set((query.get('picked_file_ids') || '').split(','));
      if (!code || !fileIds.every(id => picked.has(id))) {
        const message = fileIds.length
          ? 'Authorization cancelled or not all configured sheets were selected.'
          : 'Google authorization was cancelled.';
        res.writeHead(400).end(message);
        finish(new Error(message));
        return;
      }
      client.getToken({ code, codeVerifier: verifier, redirect_uri: redirectUri })
        .then(({ tokens }) => {
          res.end('Google authorization complete. Return to the terminal.');
          finish(null, tokens);
        })
        .catch(err => {
          res.writeHead(502).end('Google authorization failed. Return to the terminal.');
          finish(new Error('Google could not exchange the authorization code.', { cause: err }));
        });
    });
    const timer = setTimeout(() => finish(new Error('Timed out waiting for Google authorization.')), 300000);
    function finish(err, tokens) {
      clearTimeout(timer);
      server.close();
      if (err) reject(err);
      else resolve(tokens);
    }
    server.once('error', finish);
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
      const url = new URL(client.generateAuthUrl({
        access_type: 'offline', prompt: 'consent select_account', scope, state, redirect_uri: redirectUri,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256'
      }));
      if (fileIds.length) {
        url.searchParams.set('trigger_onepick', 'true');
        url.searchParams.set('file_ids', fileIds.join(','));
        if (fileIds.length > 1) url.searchParams.set('allow_multiple', 'true');
      }
      import('open').then(({ default: open }) => open(url.href)).catch(finish);
    });
  });
}

function readJson(text, message) {
  return Promise.resolve().then(() => JSON.parse(text)).catch(() => {
    throw new Error(message);
  });
}

async function withGoogleAccess(filename, ids, action) {
  const text = await readOptional(filename);
  if (text === undefined) throw new Error(`Google Desktop OAuth client JSON not found: ${filename}`);
  const invalidClient = `Expected a Google Desktop OAuth client JSON file at ${filename}.`;
  const credentials = await readJson(text, invalidClient);
  const installed = credentials?.installed;
  if (typeof installed?.client_id !== 'string' || !installed.client_id.trim() ||
      typeof installed.client_secret !== 'string' || !installed.client_secret.trim()) {
    throw new Error(invalidClient);
  }
  const client = new OAuth2Client({ clientId: installed.client_id, clientSecret: installed.client_secret });
  const suffix = createHash('sha256').update(installed.client_id).digest('hex').slice(0, 20);
  const cache = path.join(configDir, `google-token-${suffix}.json`);
  const fileIds = [...new Set(ids)];
  const run = async () => {
    const { token } = await client.getAccessToken().catch(err => {
      throw new Error('Google could not refresh the cached authorization.', { cause: err });
    });
    return action(token);
  };
  const cached = await readOptional(cache);
  if (cached !== undefined) {
    const invalidCache = `Invalid Google token cache. Remove ${cache} and run again to sign in.`;
    const tokens = await readJson(cached, invalidCache);
    if (typeof tokens?.refresh_token !== 'string' || !tokens.refresh_token) throw new Error(invalidCache);
    client.setCredentials(tokens);
    return run().catch(err => {
      if (err.cause?.response?.data?.error !== 'invalid_grant' &&
          ![401, 403, 404].includes(err.data?.res?.statusCode)) throw err;
      return authorize();
    });
  }
  return authorize();

  async function authorize() {
    const tokens = await consent(client, fileIds);
    if (!tokens.access_token) throw new Error('Google did not return an access token.');
    const result = await action(tokens.access_token);
    if (tokens.refresh_token) {
      await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
      const temp = `${cache}.${randomBytes(8).toString('hex')}.tmp`;
      await fs.writeFile(temp, JSON.stringify({ refresh_token: tokens.refresh_token }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, cache).finally(() => fs.rm(temp, { force: true }));
    } else {
      console.warn('Google did not return a refresh token; future runs may need browser consent again.');
    }
    return result;
  }
}

module.exports = { withGoogleAccess };
