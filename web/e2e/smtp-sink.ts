// A minimal SMTP server for the e2e tests: it accepts any mail and lets a test read it back over
// HTTP (GET /mail?to=<address> → the text of the latest message to that address, 404 if none).
import { createServer as http } from 'node:http';
import { createServer as tcp } from 'node:net';

const SMTP_PORT = Number(process.env.SMTP_PORT ?? 2526);
const HTTP_PORT = Number(process.env.SINK_PORT ?? 2527);

/** Undoes the transfer encoding of the body so a test can read the text. */
function decode(raw: string): string {
  const [head = '', ...rest] = raw.split('\n\n');
  const body = rest.join('\n\n');
  if (/content-transfer-encoding:\s*base64/i.test(head)) {
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) {
    const bytes = body
      .replace(/=\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
    return Buffer.from(bytes, 'latin1').toString('utf8');
  }
  return body;
}

const mails: { to: string; text: string }[] = [];

tcp((socket) => {
  let to = '';
  let data = '';
  let inData = false;
  let buffer = '';
  const say = (line: string) => socket.write(`${line}\r\n`);
  say('220 sink ready');
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    for (let i = buffer.indexOf('\r\n'); i >= 0; i = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (inData) {
        if (line === '.') {
          inData = false;
          mails.push({ to, text: decode(data) });
          data = '';
          say('250 queued');
        } else data += `${line}\n`;
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') say('250 sink');
      else if (cmd === 'RCPT') {
        to = /<([^>]*)>/.exec(line)?.[1] ?? '';
        say('250 ok');
      } else if (cmd === 'DATA') {
        inData = true;
        say('354 go on');
      } else if (cmd === 'QUIT') {
        say('221 bye');
        socket.end();
      } else say('250 ok');
    }
  });
  socket.on('error', () => {});
}).listen(SMTP_PORT);

http((req, res) => {
  const url = new URL(req.url ?? '/', 'http://sink');
  if (url.pathname === '/') return void res.end('ok');
  const to = url.searchParams.get('to');
  const mail = [...mails].reverse().find((m) => m.to === to);
  if (!mail) return void res.writeHead(404).end();
  res.end(mail.text);
}).listen(HTTP_PORT);
