import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { folderAccess } from '../src/folderAccess.js';

const mac = { skip: process.platform !== 'darwin' };
const card = { name: 'request_user_input_async' };
const command = cmd => ({ entry: { name: 'exec_command' }, args: { cmd } });
function consent(request, answer = 'Allow once') {
  const question = request.args.questions[0].title;
  request.accessRequest('{"accepted":true}', `<send_user_message_question_reply>${JSON.stringify([{ question, answer }])}</send_user_message_question_reply>`);
}

test('Allow once releases just one of two parallel protected commands', mac, () => {
  const folder = '/Volumes/fixture/project';
  const take = folderAccess(folder, 'claude', card);
  const queue = [command('ls'), command('pwd')];
  const calls = [...queue];

  const [request] = take(queue);
  consent(request);

  assert.deepEqual(take(queue), [calls[0]]);
  assert.equal(take(queue)[0].entry.name, card.name);
  assert.equal(take([command('ls')])[0].entry.name, card.name);
  assert.equal(folderAccess(folder, 'claude', card)([command('ls')])[0].entry.name, card.name);
  assert.equal(take([command('cat /Volumes/fixture/project2/file')])[0].entry.name, card.name);
});

test('literal personal paths respect component boundaries and shell escaping', mac, () => {
  const take = folderAccess(null, 'claude', card);
  const home = os.userInfo().homedir;

  assert.equal(take([command('ls ~/DesktopProjects')])[0].entry.name, 'exec_command');
  assert.equal(take([command('ls ~/Library/Mobile\\ Documents')])[0].entry.name, card.name);
  assert.equal(take([command('ls "$HOME/Documents"')])[0].entry.name, card.name);
  assert.equal(take([command('ls /System/Volumes/Data' + home + '/Music')])[0].entry.name, card.name);
  for (const path of ['~/Developer/../Desktop/file', '~/Documents/../Desktop/file', '~/./Desktop/file']) {
    assert.match(take([command('cat ' + path)])[0].args.questions[0].title, /Desktop/);
  }
});

test('a missing card or a delivery receipt alone cannot authorize file access', mac, () => {
  for (const tool of [null, card]) {
    const take = folderAccess('/Volumes/fixture', 'grok', tool);
    const replies = [];
    const queue = [{ ...command('pwd'), reply: content => replies.push(content) }];

    if (tool) take(queue)[0].accessRequest('{"accepted":true}', '');

    assert.deepEqual(take(queue), []);
    assert.match(replies[0][0].text, /not approved/);
  }
});

test('synchronous confirmations accept only the current question ID', mac, () => {
  const sync = { name: 'request_user_input' };
  for (const valid of [true, false]) {
    const take = folderAccess('/Volumes/fixture', 'claude', sync);
    const queue = [{ ...command('ls'), reply: () => {} }];
    const [request] = take(queue);
    const id = valid ? request.args.questions[0].id : 'previous';

    request.accessRequest(JSON.stringify({ answers: { [id]: { answers: ['Allow once'] } } }), '');

    assert.equal(take(queue).length, valid ? 1 : 0);
  }
});

// A remembered decision must survive a new turn, remain scoped to its provider
// and folder, and stop authorizing calls immediately after revocation.
for (const answer of ['Allow for this chat', 'Always allow']) {
  test(`${answer} persists only for the selected scope and supports revocation`, mac, t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-grants-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const project = '/Volumes/fixture/project';
    const make = (threadId = 'thread-one', provider = 'claude', folder = project) =>
      folderAccess(folder, provider, card, { threadId, home });
    const take = make();
    const queue = [command('pwd')];

    consent(take(queue)[0], answer);

    assert.equal(take(queue)[0].entry.name, 'exec_command');
    assert.equal(make()([command('ls')])[0].entry.name, 'exec_command');
    assert.equal(make('thread-two')([command('pwd')])[0].entry.name, answer === 'Always allow' ? 'exec_command' : card.name);
    const google = make('thread-one', 'antigravity')([command('ls')])[0];
    assert.equal(google.entry.name, card.name);
    assert.match(google.args.questions[0].title, /Allow Google Antigravity to access/);
    assert.equal(make('thread-one', 'grok')([command('ls')])[0].entry.name, card.name);
    assert.equal(make('thread-one', 'claude', project + '2')([command('ls')])[0].entry.name, card.name);
    const directory = path.join(home, 'folder-grants');
    const files = fs.readdirSync(directory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^[a-f0-9]{64}\.json$/);
    const file = path.join(directory, files[0]);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { provider: 'claude', folder: project, threadId: answer === 'Always allow' ? null : 'thread-one' });
    fs.unlinkSync(file);
    assert.equal(take([command('ls')])[0].entry.name, card.name);
  });
}
