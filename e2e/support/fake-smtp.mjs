// Fake mail server: accepts mail and appends it to a file. Usage: node fake-smtp.mjs <port> <file>
// A recipient containing "bounce" is refused, to exercise delivery failures.

import fs from 'node:fs';
import net from 'node:net';

const [port, file] = process.argv.slice(2);
const address = line => /<([^>]*)>/.exec(line)?.[1] ?? line.split(':').slice(1).join(':').trim();

net.createServer(socket => {
  let buffer = '';
  let from = '';
  let to = [];
  let data = null; // Lines of the message while one is being sent.

  const say = line => socket.write(`${line}\r\n`);
  const reset = () => { from = ''; to = []; data = null; };

  function handle(line) {
    if (data) {
      if (line !== '.') return data.push(line.startsWith('..') ? line.slice(1) : line);
      fs.appendFileSync(file, `${JSON.stringify({
        from, to, at: new Date().toISOString(), raw: data.join('\r\n'),
      })}\n`);
      reset();
      return say('250 2.0.0 Accepted');
    }
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === 'EHLO') return socket.write('250-fake-smtp\r\n250 8BITMIME\r\n');
    if (verb === 'HELO') return say('250 fake-smtp');
    if (verb === 'MAIL') { from = address(line); return say('250 2.1.0 OK'); }
    if (verb === 'RCPT') {
      const recipient = address(line);
      if (recipient.includes('bounce')) return say('550 5.1.1 No such mailbox');
      to.push(recipient);
      return say('250 2.1.5 OK');
    }
    if (verb === 'DATA') {
      if (to.length === 0) return say('554 5.5.1 No valid recipients');
      data = [];
      return say('354 End data with <CR><LF>.<CR><LF>');
    }
    if (verb === 'RSET') { reset(); return say('250 2.0.0 OK'); }
    if (verb === 'NOOP') return say('250 2.0.0 OK');
    if (verb === 'QUIT') { say('221 2.0.0 Bye'); return socket.end(); }
    return say('502 5.5.2 Not implemented');
  }

  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      handle(line);
    }
  });
  socket.on('error', () => socket.destroy());
  say('220 fake-smtp ready');
}).listen(Number(port), '127.0.0.1', () => console.log(`fake smtp on ${port}`));
