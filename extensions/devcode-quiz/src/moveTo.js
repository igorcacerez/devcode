/*---------------------------------------------------------------------------------------------
 *  DEV CODE - "Mover para Pasta…" (botão direito no Explorer).
 *  Move arquivos/pastas DENTRO do projeto pela própria IDE (WorkspaceEdit), assim o vigia de
 *  arquivos reconhece a mudança e o arquivo continua do aluno. Mover por fora (Windows) continua
 *  bloqueado pelo vigia.
 *--------------------------------------------------------------------------------------------*/
'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['.git', '.devcode', 'node_modules', '.venv', 'venv', '__pycache__', '.expo', 'dist', 'build']);

function listFolders(root, dir, out) {
	let entries;
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
	for (const e of entries) {
		if (!e.isDirectory() || SKIP.has(e.name)) { continue; }
		const full = path.join(dir, e.name);
		out.push(full);
		listFolders(root, full, out);
	}
	return out;
}

/**
 * @param {vscode.Uri | undefined} uri item clicado
 * @param {vscode.Uri[] | undefined} uris itens selecionados no Explorer
 */
async function moveTo(uri, uris) {
	const items = (uris && uris.length ? uris : uri ? [uri] : []).filter(u => u.scheme === 'file');
	if (!items.length) {
		vscode.window.showInformationMessage('DEV CODE: clique com o botão direito num arquivo ou pasta do Explorer e escolha "Mover para Pasta…".');
		return;
	}
	const folder = vscode.workspace.getWorkspaceFolder(items[0]);
	if (!folder) { return; }
	const root = folder.uri.fsPath;
	const sources = items.map(u => u.fsPath);
	const folders = [root, ...listFolders(root, root, [])]
		// não dá para mover uma pasta para dentro dela mesma
		.filter(f => !sources.some(s => f === s || f.startsWith(s + path.sep)));
	const picks = folders.map(f => {
		const rel = path.relative(root, f).split(path.sep).join('/');
		return { label: `$(folder) ${rel || '(raiz do projeto)'}`, description: rel ? '' : path.basename(root), dir: f };
	});
	picks.push({ label: '$(new-folder) Nova pasta…', dir: '__new' });
	const names = items.map(u => path.basename(u.fsPath)).join(', ');
	const pick = await vscode.window.showQuickPick(picks, { title: `Mover "${names}" para qual pasta?`, placeHolder: 'Digite para filtrar as pastas', matchOnDescription: true });
	if (!pick) { return; }
	let target = pick.dir;
	if (target === '__new') {
		const name = await vscode.window.showInputBox({
			title: 'Nome da nova pasta (dentro do projeto)', placeHolder: 'ex.: css  ou  assets/estilos',
			validateInput: v => !v.trim() ? 'Digite um nome' : /[<>:"|?*]|\.\./.test(v) ? 'Nome inválido' : undefined,
		});
		if (!name) { return; }
		target = path.join(root, ...name.trim().split(/[\\/]+/).filter(Boolean));
		await vscode.workspace.fs.createDirectory(vscode.Uri.file(target));
	}
	const edit = new vscode.WorkspaceEdit();
	const conflicts = [];
	let moves = 0;
	for (const src of sources) {
		if (path.dirname(src) === target) { continue; }
		const dest = path.join(target, path.basename(src));
		if (fs.existsSync(dest)) { conflicts.push(path.basename(src)); continue; }
		edit.renameFile(vscode.Uri.file(src), vscode.Uri.file(dest));
		moves++;
	}
	if (conflicts.length) {
		vscode.window.showWarningMessage(`DEV CODE: já existe ${conflicts.join(', ')} na pasta de destino. Renomeie antes de mover.`);
	}
	if (moves) {
		const ok = await vscode.workspace.applyEdit(edit);
		if (ok) { vscode.window.setStatusBarMessage(`$(check) DEV CODE: movido para ${path.relative(root, target) || 'a raiz do projeto'}`, 3000); }
	}
}

module.exports = { moveTo };
