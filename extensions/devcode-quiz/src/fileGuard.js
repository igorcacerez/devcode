/*---------------------------------------------------------------------------------------------
 *  DEV CODE - vigia de arquivos do projeto.
 *
 *  Todo arquivo de código do projeto precisa ter "nascido" dentro da IDE:
 *    - criado pelo Explorer / assistente de projeto (vazio), ou
 *    - salvo pelo editor (o conteúdo no disco é igual ao que o editor salvou).
 *  Arquivos recebidos do Git entram apenas quando o commit tem assinatura do DEV CODE
 *  ou o repositório foi confiado pelo professor; os demais vão para a quarentena.
 *  Se um arquivo de código aparece ou muda no disco por fora (colado pelo Windows Explorer,
 *  baixado do navegador direto na pasta, copiado de um pendrive…):
 *    - arquivo NOVO   → é excluído (vai para a lixeira);
 *    - arquivo ALTERADO → volta ao último conteúdo conhecido.
 *  Imagens, áudios e vídeos são sempre permitidos.
 *
 *  O estado (hash + cópia de cada arquivo) fica no storage da extensão, FORA da pasta do
 *  projeto, então arquivos colados com a IDE fechada também são detectados ao abrir.
 *--------------------------------------------------------------------------------------------*/
'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const MEDIA = /\.(png|jpe?g|gif|bmp|webp|svg|ico|tiff?|avif|heic|mp3|wav|ogg|oga|m4a|aac|flac|opus|weba|mp4|webm|mkv|mov|avi|wmv|m4v|ogv|fdb|db|sqlite|sqlite3|db3|db-journal|db-wal|db-shm)$/i;

/** Arquivos protegidos: código-fonte e afins. Dados gerados por programas (.txt, .csv…) ficam livres. */
const CODE = /\.(py|pyw|pyi|ipynb|js|mjs|cjs|jsx|ts|tsx|html?|css|scss|sass|less|php|c|h|cpp|cc|cxx|hpp|hh|cs|java|kt|kts|go|rs|rb|swift|dart|lua|r|pl|sh|bash|ps1|psm1|bat|cmd|vue|svelte|sql|json|jsonc|xml|yaml|yml|toml|md|ini|cfg|devproto|devtest|devdiagram)$/i;

/** Pastas ignoradas (ambientes, dependências, saídas de build). */
const IGNORED_DIRS = new Set(['.expo', '.venv', 'venv', 'env', 'node_modules', '__pycache__', '.git', '.devcode', '.idea', '.pytest_cache', '.mypy_cache', 'bin', 'obj', 'out', 'dist', 'build', 'target']);
const QUARANTINE_REASON = 'Commit sem assinatura do DEV CODE (feito fora da IDE)';

const extOf = f => path.extname(f).toLowerCase();
const sha = s =>crypto.createHash('sha256').update(s).digest('hex');
const stripBom = b => (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) ? b.subarray(3) : b;

function isGuarded(root, file) {
	const rel = path.relative(root, file);
	if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { return false; }
	if (rel.split(path.sep).some(part => IGNORED_DIRS.has(part))) { return false; }
	if (MEDIA.test(file)) { return false; }
	// manifestos de dependências: alterados pelo npm install / npx expo install
	if (/^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i.test(path.basename(file))) { return false; }
	return CODE.test(file);
}

/** Chave estável da pasta (independe de maiúsculas no Windows). */
function folderKey(root) {
	const norm = path.resolve(root);
	return sha(process.platform === 'win32' ? norm.toLowerCase() : norm).slice(0, 24);
}

/** O estado fica no armazenamento GLOBAL da extensão (fora da pasta), por pasta. */
function stateDirFor(context, root) {
	return path.join(context.globalStorageUri.fsPath, 'fileguard', folderKey(root));
}

function normalizeRel(rel) {
	return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function safeRel(rel) {
	const value = normalizeRel(rel);
	return !!value && !value.split('/').some(part => !part || part === '.' || part === '..');
}

function quarantineIndexPath(stateDir) {
	return path.join(stateDir, 'quarantine.json');
}

function quarantineContentPath(stateDir, rel) {
	return path.join(stateDir, 'quarantine', sha(normalizeRel(rel)));
}

function readQuarantine(context, root) {
	try {
		const items = JSON.parse(fs.readFileSync(quarantineIndexPath(stateDirFor(context, root)), 'utf8'));
		return Array.isArray(items) ? items.filter(item => item && safeRel(item.rel)) : [];
	} catch { return []; }
}

function saveQuarantined(context, root, rel, content) {
	rel = normalizeRel(rel);
	if (!safeRel(rel)) { throw new Error('Caminho inválido para quarentena.'); }
	const stateDir = stateDirFor(context, root);
	const file = quarantineContentPath(stateDir, rel);
	const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, buf);
	const entry = {
		rel,
		savedAt: new Date().toISOString(),
		size: buf.length,
		lines: require('./authorship').countLines(buf),
		reason: QUARANTINE_REASON,
	};
	const items = readQuarantine(context, root).filter(item => item.rel !== rel);
	items.push(entry);
	fs.writeFileSync(quarantineIndexPath(stateDir), JSON.stringify(items, null, '\t') + '\n', 'utf8');
	require('./authorship').recordQuarantine(root, rel, buf);
	try { vscode.commands.executeCommand('devcode.quarantine.refresh').then(undefined, () => {}); } catch { /* interface ainda não registrada */ }
	return entry;
}

function loadQuarantined(context, root, rel) {
	if (!safeRel(rel)) { return undefined; }
	try { return fs.readFileSync(quarantineContentPath(stateDirFor(context, root), rel)); } catch { return undefined; }
}

function removeQuarantined(context, root, rel) {
	if (!safeRel(rel)) { return false; }
	const stateDir = stateDirFor(context, root);
	const items = readQuarantine(context, root);
	const next = items.filter(item => item.rel !== normalizeRel(rel));
	if (next.length === items.length) { return false; }
	try { fs.unlinkSync(quarantineContentPath(stateDir, rel)); } catch { /* o índice ainda pode ser limpo */ }
	fs.writeFileSync(quarantineIndexPath(stateDir), JSON.stringify(next, null, '\t') + '\n', 'utf8');
	try { vscode.commands.executeCommand('devcode.quarantine.refresh').then(undefined, () => {}); } catch { /* interface ainda não registrada */ }
	return true;
}

function walkGuarded(root, dir, out) {
	let entries;
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (!IGNORED_DIRS.has(e.name)) { walkGuarded(root, full, out); }
		} else if (e.isFile() && isGuarded(root, full)) {
			out.push(full);
		}
	}
	return out;
}

/**
 * Registra uma pasta como projeto confiável do DEV CODE, com o conteúdo atual como base.
 * Só é chamado pelo próprio DEV CODE: assistente de Novo Projeto.
 * Clones usam trustFolderChecked para validar cada arquivo antes de registrá-lo.
 */
function trustFolder(context, root) {
	const stateDir = stateDirFor(context, root);
	const snapDir = path.join(stateDir, 'snapshots');
	fs.rmSync(stateDir, { recursive: true, force: true });
	fs.mkdirSync(snapDir, { recursive: true });
	const manifest = {};
	for (const f of walkGuarded(root, root, [])) {
		const rel = path.relative(root, f).split(path.sep).join('/');
		const buf = fs.readFileSync(f);
		manifest[rel] = sha(stripBom(buf));
		fs.writeFileSync(path.join(snapDir, sha(rel)), buf);
	}
	fs.writeFileSync(path.join(stateDir, 'manifest.json'), JSON.stringify(manifest));
	fs.writeFileSync(path.join(stateDir, 'folder.json'), JSON.stringify({ root, trustedAt: new Date().toISOString() }));
}

function isTrustedFolder(context, root) {
	return fs.existsSync(path.join(stateDirFor(context, root), 'manifest.json'));
}

/** Lista as pastas confiáveis que ainda existem (para "Abrir projeto"). */
function listTrustedFolders(context) {
	const base = path.join(context.globalStorageUri.fsPath, 'fileguard');
	let dirs = [];
	try { dirs = fs.readdirSync(base); } catch { return []; }
	const out = [];
	for (const d of dirs) {
		try {
			const info = JSON.parse(fs.readFileSync(path.join(base, d, 'folder.json'), 'utf8'));
			if (fs.existsSync(info.root)) { out.push(info); }
		} catch { /* ignora */ }
	}
	return out.sort((a, b) => String(b.trustedAt).localeCompare(String(a.trustedAt)));
}

function git(cwd, args) {
	return new Promise(resolve => {
		cp.execFile('git', args, { cwd, windowsHide: true, timeout: 20000 }, (err, stdout) => resolve(err ? undefined : String(stdout).trim()));
	});
}

/** O conteúdo do arquivo é idêntico ao do último commit (HEAD)? => veio do git (clone/pull/checkout). */
async function matchesGitHead(root, file) {
	const rel = path.relative(root, file).split(path.sep).join('/');
	const [headBlob, diskBlob] = await Promise.all([git(root, ['rev-parse', `HEAD:./${rel}`]), git(root, ['hash-object', '--', rel])]);
	return !!headBlob && headBlob === diskBlob ? headBlob : undefined;
}

async function isBlobAcceptedFromGit(root, rel, blob) {
	const authorship = require('./authorship');
	const [trusted, signed] = await Promise.all([
		authorship.isRepoTrusted(root),
		authorship.isBlobFromSignedCommit(root, rel, blob),
	]);
	return { trusted, signed, accepted: trusted || signed };
}

async function warnQuarantine(rels) {
	if (!rels.length) { return; }
	const button = 'Ver quarentena';
	const choice = await vscode.window.showWarningMessage(
		`Estes arquivos vieram do GitHub mas não foram digitados no DEV CODE e foram para a QUARENTENA: ${rels.join(', ')}. Você pode ver o conteúdo em 'Quarentena', mas precisa digitar de novo. Só o professor pode liberar.`,
		{ modal: true }, button);
	if (choice === button) { await vscode.commands.executeCommand('devcode.quarantine.show'); }
}

async function trustFolderChecked(context, root) {
	const stateDir = stateDirFor(context, root);
	const snapDir = path.join(stateDir, 'snapshots');
	fs.rmSync(stateDir, { recursive: true, force: true });
	fs.mkdirSync(snapDir, { recursive: true });
	const authorship = require('./authorship');
	await authorship.installHooks(root, context.extensionPath);
	const trustedRepo = await authorship.isRepoTrusted(root);
	const manifest = {};
	const quarantined = [];
	for (const file of walkGuarded(root, root, [])) {
		const rel = path.relative(root, file).split(path.sep).join('/');
		const buf = fs.readFileSync(file);
		const blob = await matchesGitHead(root, file);
		const signed = blob ? await authorship.isBlobFromSignedCommit(root, rel, blob) : false;
		if (blob && (trustedRepo || signed)) {
			manifest[rel] = sha(stripBom(buf));
			fs.writeFileSync(path.join(snapDir, sha(rel)), buf);
			if (signed) { authorship.recordReceivedSigned(root, rel, buf); }
			continue;
		}
		saveQuarantined(context, root, rel, buf);
		try { fs.unlinkSync(file); } catch {
			try { await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true }); } catch {
				try { fs.unlinkSync(file); } catch { /* sem permissão */ }
			}
		}
		quarantined.push(rel);
	}
	fs.writeFileSync(path.join(stateDir, 'manifest.json'), JSON.stringify(manifest));
	fs.writeFileSync(path.join(stateDir, 'folder.json'), JSON.stringify({ root, trustedAt: new Date().toISOString() }));
	try { vscode.commands.executeCommand('devcode.quarantine.refresh').then(undefined, () => {}); } catch { /* interface ainda não registrada */ }
	if (quarantined.length) { await warnQuarantine(quarantined); }
	return quarantined;
}

function acceptQuarantinedFile(context, root, file, content) {
	for (const guard of guards) {
		if (path.resolve(guard.root) === path.resolve(root) && isGuarded(guard.root, file)) {
			guard.accept(file, content);
			return;
		}
	}
	const rel = path.relative(root, file).split(path.sep).join('/');
	if (!isGuarded(root, file) || !safeRel(rel)) { throw new Error('Arquivo fora do projeto ou não protegido.'); }
	const stateDir = stateDirFor(context, root);
	const manifestFile = path.join(stateDir, 'manifest.json');
	let manifest = {};
	try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { /* ainda sem manifesto */ }
	const snapDir = path.join(stateDir, 'snapshots');
	fs.mkdirSync(snapDir, { recursive: true });
	manifest[rel] = sha(stripBom(content));
	fs.writeFileSync(path.join(snapDir, sha(rel)), content);
	fs.writeFileSync(manifestFile, JSON.stringify(manifest));
}

class FileGuard {
	constructor(context, folder) {
		this.context = context;
		this.root = folder.uri.fsPath;
		this.stateDir = stateDirFor(context, this.root);
		this.snapDir = path.join(this.stateDir, 'snapshots');
		this.manifestFile = path.join(this.stateDir, 'manifest.json');
		fs.mkdirSync(this.snapDir, { recursive: true });
		/** rel -> hash */
		this.manifest = this.readManifest();
		/** caminho absoluto -> hash salvo pelo editor */
		this.savedByEditor = new Map();
		/** caminhos criados pelo Explorer/API da IDE */
		this.createdByIde = new Set();
		/** escritas do próprio DEV CODE (restaurações): caminho -> hash escrito */
		this.selfWrites = new Map();
		this.timers = new Map();
		this.disposables = [];
	}

	// ------------------------------------------------------------------ estado

	readManifest() {
		try { return JSON.parse(fs.readFileSync(this.manifestFile, 'utf8')); } catch { return undefined; }
	}

	writeManifest() {
		fs.writeFileSync(this.manifestFile, JSON.stringify(this.manifest));
	}

	rel(file) { return path.relative(this.root, file).split(path.sep).join('/'); }
	snapPath(rel) { return path.join(this.snapDir, sha(rel)); }

	accept(file, buf) {
		const rel = this.rel(file);
		this.manifest[rel] = sha(stripBom(buf));
		fs.writeFileSync(this.snapPath(rel), buf);
		this.scheduleManifestWrite();
	}

	forget(file) {
		const rel = this.rel(file);
		if (this.manifest[rel] !== undefined) {
			delete this.manifest[rel];
			try { fs.unlinkSync(this.snapPath(rel)); } catch { /* ok */ }
			this.scheduleManifestWrite();
		}
	}

	/** Pasta movida/renomeada pela IDE: os arquivos dela continuam confiáveis no novo lugar. */
	moveFolder(oldDir, newDir) {
		const oldPrefix = this.rel(oldDir) + '/';
		for (const rel of Object.keys(this.manifest)) {
			if (!rel.startsWith(oldPrefix)) { continue; }
			const newFile = path.join(newDir, rel.slice(oldPrefix.length));
			this.forget(path.join(this.root, rel));
			if (fs.existsSync(newFile)) { this.accept(newFile, fs.readFileSync(newFile)); }
		}
	}

	/** Esvazia o arquivo (troca de extensão) e registra o arquivo vazio. */
	wipe(file) {
		const empty = Buffer.alloc(0);
		this.selfWrites.set(file, sha(empty));
		try { fs.writeFileSync(file, empty); } catch { /* sem permissão */ }
		if (isGuarded(this.root, file)) { this.accept(file, empty); }
		// editor aberto com o arquivo: esvazia também o texto (senão salvar devolveria o código)
		const doc = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && path.resolve(d.uri.fsPath) === path.resolve(file));
		if (doc && doc.getText().length) {
			const edit = new vscode.WorkspaceEdit();
			edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), '');
			vscode.workspace.applyEdit(edit).then(() => doc.save()).then(undefined, () => {});
		}
	}

	scheduleManifestWrite() {
		clearTimeout(this.manifestTimer);
		this.manifestTimer = setTimeout(() => this.writeManifest(), 500);
	}

	knownHashes() { return new Set(Object.values(this.manifest)); }

	// ------------------------------------------------------------------ varredura inicial

	walk(dir, out) {
		let entries;
		try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (!IGNORED_DIRS.has(e.name)) { this.walk(full, out); }
			} else if (e.isFile() && isGuarded(this.root, full)) {
				out.push(full);
			}
		}
	}

	/** @returns {Promise<boolean>} false se a pasta não é um projeto do DEV CODE */
	async initialScan() {
		if (!this.manifest) {
			return false; // pasta que não foi criada/clonada pelo DEV CODE
		}
		const files = [];
		this.walk(this.root, files);
		const removed = [], restored = [], quarantined = [];
		for (const f of files) {
			const r = await this.verify(f, { silent: true });
			if (r === 'removed') { removed.push(this.rel(f)); }
			if (r === 'restored') { restored.push(this.rel(f)); }
			if (r === 'quarantined') { quarantined.push(this.rel(f)); }
		}
		// entradas de arquivos que não existem mais
		for (const rel of Object.keys(this.manifest)) {
			if (!fs.existsSync(path.join(this.root, rel))) { this.forget(path.join(this.root, rel)); }
		}
		this.report(removed, restored);
		await warnQuarantine(quarantined);
		return true;
	}

	// ------------------------------------------------------------------ verificação

	/** @returns {'ok'|'accepted'|'removed'|'restored'|'quarantined'|'skipped'} */
	async verify(file, { silent } = {}) {
		if (!isGuarded(this.root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { return 'skipped'; }
		const buf = fs.readFileSync(file);
		const h = sha(stripBom(buf));
		const rel = this.rel(file);

		if (this.selfWrites.get(file) === h) { this.selfWrites.delete(file); return 'ok'; }

		if (this.manifest[rel] === h) { return 'ok'; }

		// 1) Salvo pelo editor da IDE
		if (this.savedByEditor.get(file) === h) {
			this.accept(file, buf);
			return 'accepted';
		}
		// 2) Criado pelo Explorer da IDE: vazio, ou cópia de um arquivo do próprio aluno
		if (this.createdByIde.has(file) && (buf.length === 0 || this.knownHashes().has(h))) {
			this.createdByIde.delete(file);
			this.accept(file, buf);
			return 'accepted';
		}

		// 3) Igual ao último commit: só entra no manifesto se veio de commit assinado ou repo confiável
		const blob = await matchesGitHead(this.root, file);
		if (blob) {
			const authorship = require('./authorship');
			const approval = await isBlobAcceptedFromGit(this.root, rel, blob);
			if (approval.accepted) {
				const changed = this.manifest[rel] !== h;
				this.accept(file, buf);
				if (changed && approval.signed) { authorship.recordReceivedSigned(this.root, rel, buf); }
				return 'accepted';
			}
			saveQuarantined(this.context, this.root, rel, buf);
			if (this.manifest[rel] !== undefined && fs.existsSync(this.snapPath(rel))) {
				const snap = fs.readFileSync(this.snapPath(rel));
				this.selfWrites.set(file, sha(stripBom(snap)));
				fs.writeFileSync(file, snap);
				if (!silent) { await warnQuarantine([rel]); }
				return 'quarantined';
			}
			this.forget(file);
			try {
				await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
			} catch {
				try { fs.unlinkSync(file); } catch { /* sem permissão */ }
			}
			if (!silent) { await warnQuarantine([rel]); }
			return 'quarantined';
		}

		// 4) Veio de fora
		if (this.manifest[rel] !== undefined && fs.existsSync(this.snapPath(rel))) {
			const snap = fs.readFileSync(this.snapPath(rel));
			this.selfWrites.set(file, sha(stripBom(snap)));
			fs.writeFileSync(file, snap);
			if (!silent) { this.report([], [rel]); }
			return 'restored';
		}
		this.forget(file);
		try {
			await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
		} catch {
			try { fs.unlinkSync(file); } catch { /* sem permissão */ }
		}
		if (!silent) { this.report([rel], []); }
		return 'removed';
	}

	schedule(file) {
		clearTimeout(this.timers.get(file));
		this.timers.set(file, setTimeout(() => {
			this.timers.delete(file);
			this.verify(file).catch(err => console.error('[DEV CODE fileGuard]', err));
		}, 400));
	}

	report(removed, restored) {
		if (!removed.length && !restored.length) { return; }
		const parts = [];
		if (removed.length) { parts.push(`Arquivos colados/copiados para o projeto foram EXCLUÍDOS: ${removed.join(', ')}`); }
		if (restored.length) { parts.push(`Arquivos alterados por fora da IDE voltaram ao conteúdo anterior: ${restored.join(', ')}`); }
		vscode.window.showWarningMessage(
			`DEV CODE: ${parts.join('. ')}. O código deve ser digitado no editor. (Imagens, áudios e vídeos são permitidos.)`,
			{ modal: true });
	}

	// ------------------------------------------------------------------ eventos

	async start() {
		if (!(await this.initialScan())) {
			return false;
		}

		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.root, '**/*'));
		this.disposables.push(watcher,
			watcher.onDidCreate(u => this.schedule(u.fsPath)),
			watcher.onDidChange(u => this.schedule(u.fsPath)),
			watcher.onDidDelete(u => { if (!fs.existsSync(u.fsPath)) { this.forget(u.fsPath); } }),

			vscode.workspace.onDidSaveTextDocument(doc => {
				if (doc.uri.scheme === 'file') {
					this.savedByEditor.set(doc.uri.fsPath, sha(Buffer.from(doc.getText(), 'utf8')));
					this.schedule(doc.uri.fsPath);
				}
			}),
			vscode.workspace.onDidSaveNotebookDocument(nb => {
				if (nb.uri.scheme === 'file' && fs.existsSync(nb.uri.fsPath)) {
					this.savedByEditor.set(nb.uri.fsPath, sha(stripBom(fs.readFileSync(nb.uri.fsPath))));
					this.schedule(nb.uri.fsPath);
				}
			}),
			vscode.workspace.onDidCreateFiles(e => {
				for (const u of e.files) { this.createdByIde.add(u.fsPath); this.schedule(u.fsPath); }
			}),
			vscode.workspace.onDidRenameFiles(e => {
				const changedExt = [];
				for (const { oldUri, newUri } of e.files) {
					const isDir = fs.existsSync(newUri.fsPath) && fs.statSync(newUri.fsPath).isDirectory();
					if (isDir) { this.moveFolder(oldUri.fsPath, newUri.fsPath); continue; }
					const oldRel = this.rel(oldUri.fsPath);
					const known = this.manifest[oldRel] !== undefined;
					this.forget(oldUri.fsPath);
					if (!fs.existsSync(newUri.fsPath)) { continue; }
					// trocar a extensão (ex.: .svg -> .html, .txt -> .py) apaga todo o conteúdo
					if (extOf(oldUri.fsPath) !== extOf(newUri.fsPath) && (isGuarded(this.root, oldUri.fsPath) || isGuarded(this.root, newUri.fsPath))) {
						this.wipe(newUri.fsPath);
						changedExt.push(`${path.basename(oldUri.fsPath)} → ${path.basename(newUri.fsPath)}`);
						continue;
					}
					// arquivo do aluno movido de pasta ou renomeado (mesma extensão): continua confiável
					if (known) {
						this.accept(newUri.fsPath, fs.readFileSync(newUri.fsPath));
					} else {
						this.schedule(newUri.fsPath);
					}
				}
				if (changedExt.length) {
					vscode.window.showWarningMessage(
						`DEV CODE: não é permitido trocar a extensão de um arquivo. O conteúdo foi APAGADO: ${changedExt.join(', ')}. ` +
						'Para usar outra linguagem, crie um arquivo novo e digite o código nele.', { modal: true });
				}
			}),
			vscode.workspace.onDidDeleteFiles(e => e.files.forEach(u => this.forget(u.fsPath))),
		);
		return true;
	}

	/** Revalida tudo (ex.: depois de um git pull). */
	async rescan() {
		require('./authorship').clearBlobCache();
		const files = [];
		this.walk(this.root, files);
		const removed = [], restored = [], quarantined = [];
		for (const f of files) {
			const r = await this.verify(f, { silent: true });
			if (r === 'removed') { removed.push(this.rel(f)); }
			if (r === 'restored') { restored.push(this.rel(f)); }
			if (r === 'quarantined') { quarantined.push(this.rel(f)); }
		}
		this.report(removed, restored);
		await warnQuarantine(quarantined);
	}

	dispose() {
		clearTimeout(this.manifestTimer);
		if (this.manifest) { this.writeManifest(); }
		this.timers.forEach(t => clearTimeout(t));
		this.disposables.forEach(d => d.dispose());
	}
}

const guards = [];

async function registerFileGuard(context) {
	for (const folder of vscode.workspace.workspaceFolders || []) {
		if (folder.uri.scheme !== 'file') { continue; }
		const guard = new FileGuard(context, folder);
		context.subscriptions.push(guard);
		let ok = false;
		try { ok = await guard.start(); } catch (err) { console.error('[DEV CODE fileGuard]', err); }
		if (!ok) {
			await vscode.window.showErrorMessage(
				`DEV CODE: a pasta "${path.basename(folder.uri.fsPath)}" não é um projeto do DEV CODE e será fechada.\n\n` +
				'Projetos só podem ser abertos se foram criados pelo "Novo Projeto" (Python / HTML) ou baixados pelo "Projeto do Git".',
				{ modal: true });
			await vscode.commands.executeCommand('workbench.action.closeFolder');
			return;
		}
		guards.push(guard);
	}
}

/**
 * Aceita um arquivo gravado pelo próprio DEV CODE (ex.: nova tela do protótipo, imagem importada).
 * Com `content`, pode ser chamado ANTES de gravar: o vigia já conhece o conteúdo quando o arquivo aparecer.
 * Sem `content`, lê o arquivo do disco (precisa já existir).
 */
function acceptOwnFile(file, content) {
	for (const g of guards) {
		if (!isGuarded(g.root, file)) { continue; }
		const buf = content ?? (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
		if (buf) { g.accept(file, Buffer.isBuffer(buf) ? buf : Buffer.from(buf)); }
	}
}

async function rescanAll() {
	for (const g of guards) { await g.rescan(); }
}

module.exports = {
	registerFileGuard,
	rescanAll,
	acceptOwnFile,
	trustFolder,
	trustFolderChecked,
	isTrustedFolder,
	listTrustedFolders,
	stateDirFor,
	folderKey,
	readQuarantine,
	loadQuarantined,
	removeQuarantined,
	acceptQuarantinedFile,
	FileGuard,
	isGuarded,
};
