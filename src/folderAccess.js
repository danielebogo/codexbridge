import path from 'node:path';
import { providerLabels } from './modelConfig.js';
import { rid } from './responsesStream.js';
import { mentionedFolders, protectedPath } from './providerPrivacy.js';
import { hasGrant, saveGrant } from './folderGrants.js';
import { usesProject } from './workspaceScope.js';

const workspaceTools = new Set(['exec', 'exec_command', 'shell', 'shell_command', 'apply_patch', 'read_file', 'list_dir', 'grep_files', 'view_image', 'write_stdin']);
const choices = [
  { label: 'Deny', description: 'Keep this folder closed.' },
  { label: 'Allow once', description: 'Allow only the pending tool call.' },
  { label: 'Allow for this chat', description: 'Remember this folder for this provider in this chat.' },
  { label: 'Always allow', description: 'Remember this folder for this provider across chats.' },
];

// The desktop acknowledges delivery before a human has chosen anything.
// A simultaneous instruction or attachment should interrupt the pending call.
function answerFor(request, output, userText) {
  try {
    if (request.async) {
      const match = userText.trim().match(/^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/);
      if (!match || JSON.parse(output).accepted !== true) return;
      const answers = JSON.parse(match[1]);
      if (Array.isArray(answers) && answers.length === 1 && answers[0].question === request.title) return answers[0].answer;
    } else if (!userText) {
      const answers = JSON.parse(output).answers[request.id].answers;
      if (Array.isArray(answers) && answers.length === 1) return answers[0];
    }
  } catch {
    return;
  }
}

function requestedFolders(call, project) {
  const args = call.rawArgs ?? call.args;
  const folders = new Set();
  if (usesProject(call, project)) folders.add(project);
  if (typeof args.workdir === 'string' && path.isAbsolute(args.workdir) && protectedPath(args.workdir)) {
    const dir = path.normalize(args.workdir);
    if (!project || !dir.startsWith(project + '/')) folders.add(dir);
  }
  for (const root of mentionedFolders(JSON.stringify(args), folders)) folders.add(root);
  return folders;
}

/** Only a single operation can consume a one-time approval, even in a parallel batch. */
export function folderAccess(project, provider, questionTool, { threadId, home, connection = provider } = {}) {
  const label = provider === 'grok' ? 'Grok Build' : providerLabels[provider];
  const scope = { provider, connection, threadId, home };
  const denied = new Set();
  const once = new WeakMap();
  let interrupted = [];
  return function nextCalls(queue) {
    if (queue[0]?.questionAcknowledgement) return queue.splice(0, 1);
    for (const call of [...queue]) {
      if (call.entry.namespace || !workspaceTools.has(call.entry.name)) continue;
      const folders = requestedFolders(call, project);
      if (!folders.size) continue;
      if ([...folders].some(folder => denied.has(folder)) || (!questionTool && [...folders].some(folder => !hasGrant(scope, folder)))) {
        queue.splice(queue.indexOf(call), 1);
        call.reply([{ type: 'text', text: 'Folder access was not approved. No command ran. Do not retry through another tool. Ask for an attachment if needed.' }, ...interrupted]);
        interrupted = [];
        continue;
      }
      const folder = [...folders].find(item => !once.get(call)?.has(item) && !hasGrant(scope, item));
      if (!folder) continue;
      const ready = queue.indexOf(call);
      if (ready > 0) return queue.splice(0, ready);
      const id = rid('access_').slice(0, 15);
      const title = `Allow ${label} to access ${JSON.stringify(folder)} via Codex? Codex permissions still apply. [${id.slice(7)}]`;
      const async = questionTool.name === 'request_user_input_async';
      const question = async ? { title, options: choices.map(choice => choice.label) } : {
        id, header: 'Folder access', question: title, options: choices,
      };
      return [{
        entry: questionTool, callId: rid('call_ccb_'), queuedAt: Date.now(), args: { questions: [question] },
        accessRequest(output, userText, attachments = []) {
          const answer = attachments.length ? undefined : answerFor({ id, title, async }, output, userText);
          if (answer === 'Allow once') {
            if (!once.has(call)) once.set(call, new Set());
            once.get(call).add(folder);
            return;
          }
          if (answer === 'Allow for this chat' || answer === 'Always allow') {
            try {
              saveGrant(scope, folder, answer === 'Always allow' ? 'always' : 'chat');
              return;
            } catch {
              interrupted = [{ type: 'text', text: 'Could not save folder access. Check the permissions of the bridge configuration directory.' }];
            }
          } else if (userText || attachments.length) {
            interrupted = [{ type: 'text', text: 'New messages while waiting for folder access:\n' + userText }, ...attachments];
          }
          denied.add(folder);
        },
      }];
    }
    return queue.splice(0);
  };
}
