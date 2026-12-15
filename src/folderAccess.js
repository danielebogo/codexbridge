import { rid } from './responsesStream.js';
import { mentionedFolders, protectedPath } from './providerPrivacy.js';

const workspaceTools = new Set(['exec', 'exec_command', 'shell', 'shell_command', 'apply_patch', 'read_file', 'list_dir', 'grep_files', 'view_image', 'write_stdin']);
const allow = 'Allow this turn';

// Only a matching answer to our current card counts. The desktop acknowledges
// delivery before a human has chosen anything, sometimes in a separate response.
function approved(request, output, userText) {
  try {
    if (request.async) {
      const match = userText.trim().match(/^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/);
      if (!match || JSON.parse(output).accepted !== true) return false;
      const answers = JSON.parse(match[1]);
      return Array.isArray(answers) && answers.length === 1 && answers[0].question === request.title && answers[0].answer === allow;
    }
    const answers = JSON.parse(output).answers[request.id].answers;
    return Array.isArray(answers) && answers.length === 1 && answers[0] === allow;
  } catch {
    return false;
  }
}

/** One instance per native turn. Never persist a grant or share it with a fork. */
export function folderAccess(project, label, questionTool) {
  const decisions = new Map();
  let interrupted = [];
  return function nextCalls(queue) {
    if (queue[0].questionAcknowledgement) return queue.splice(0, 1);
    for (const call of [...queue]) {
      if (call.entry.namespace || !workspaceTools.has(call.entry.name)) continue;
      const args = call.rawArgs ?? call.args;
      const folders = new Set(project ? [project] : []);
      if (typeof args.workdir === 'string' && protectedPath(args.workdir)) folders.add(args.workdir);
      for (const root of mentionedFolders(JSON.stringify(args), folders)) folders.add(root);
      if (!folders.size) continue;
      if (!questionTool || [...folders].some(folder => decisions.get(folder) === false)) {
        queue.splice(queue.indexOf(call), 1);
        call.reply([{ type: 'text', text: 'Folder access was not approved. No command ran. Do not retry through another tool. Ask for an attachment if needed.' }, ...interrupted]);
        interrupted = [];
        continue;
      }
      const folder = [...folders].find(item => !decisions.has(item));
      if (!folder) continue;
      const id = rid('access_').slice(0, 15);
      const title = `Allow ${label} to access ${JSON.stringify(folder)} via Codex for this turn? Codex permissions still apply. [${id.slice(7)}]`;
      const async = questionTool.name === 'request_user_input_async';
      const question = async ? { title, options: ['Deny', allow] } : {
        id, header: 'Folder access', question: title, options: [
          { label: 'Deny', description: 'Keep the folder closed.' },
          { label: allow, description: 'Use Codex tools for this turn only.' },
        ],
      };
      return [{
        entry: questionTool, callId: rid('call_ccb_'), queuedAt: Date.now(), args: { questions: [question] },
        accessRequest(output, userText, attachments = []) {
          const granted = !attachments.length && (async || !userText) && approved({ id, title, async }, output, userText);
          decisions.set(folder, granted);
          if (!granted && (userText || attachments.length)) {
            interrupted = [{ type: 'text', text: 'New messages while waiting for folder access:\n' + userText }, ...attachments];
          }
        },
      }];
    }
    return queue.splice(0);
  };
}
