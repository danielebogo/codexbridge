import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { folderAccess } from '../src/folderAccess.js';

const mac = { skip: process.platform !== 'darwin' };
const card = { name: 'request_user_input_async' };
const command = cmd => ({ entry: { name: 'exec_command' }, args: { cmd } });
function consent(request) {
  const question = request.args.questions[0].title;
  request.accessRequest('{"accepted":true}', `<send_user_message_question_reply>${JSON.stringify([{ question, answer: 'Allow this turn' }])}</send_user_message_question_reply>`);
}

test('parallel protected commands share one answer within a single turn only', mac, () => {
  const folder = '/Volumes/fixture/project';
  const take = folderAccess(folder, 'Claude Code', card);
  const queue = [command('ls'), command('pwd')];
  const calls = [...queue];

  const [request] = take(queue);
  consent(request);

  assert.deepEqual(take(queue), calls);
  assert.equal(take([command('ls')])[0].entry.name, 'exec_command');
  assert.equal(folderAccess(folder, 'Claude Code', card)([command('ls')])[0].entry.name, card.name);
  assert.equal(take([command('cat /Volumes/fixture/project2/file')])[0].entry.name, card.name);
});

test('literal personal paths respect component boundaries and shell escaping', mac, () => {
  const take = folderAccess(null, 'Claude Code', card);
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
    const take = folderAccess('/Volumes/fixture', 'Grok Build', tool);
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
    const take = folderAccess('/Volumes/fixture', 'Claude Code', sync);
    const queue = [{ ...command('ls'), reply: () => {} }];
    const [request] = take(queue);
    const id = valid ? request.args.questions[0].id : 'previous';

    request.accessRequest(JSON.stringify({ answers: { [id]: { answers: ['Allow this turn'] } } }), '');

    assert.equal(take(queue).length, valid ? 1 : 0);
  }
});
