import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const homeDir = os.homedir();

const configDir = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'opencode')
  : path.join(homeDir, '.config', 'opencode');

const dataDir = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'opencode')
  : path.join(homeDir, '.local', 'share', 'opencode');

const stateDir = process.env.XDG_STATE_HOME
  ? path.join(process.env.XDG_STATE_HOME, 'opencode')
  : path.join(homeDir, '.local', 'state', 'opencode');

interface SyncConfig {
  git: {
    remote: string;
    branch: string;
    token?: string;
  };
  age: {
    keyFile: string;
    publicKey: string;
  };
  sync: {
    includeConfig: boolean;
    includeSessions: boolean;
    includeSecrets: boolean;
    includeState: boolean;
    includeSkills: boolean;
  };
  autoSync: boolean;
}

const defaultConfig: SyncConfig = {
  git: {
    remote: '',
    branch: 'main'
  },
  age: {
    keyFile: path.join(configDir, 'opencode-age.key'),
    publicKey: ''
  },
  sync: {
    includeConfig: true,
    includeSessions: true,
    includeSecrets: true,
    includeState: true,
    includeSkills: true
  },
  autoSync: false
};

function deepMerge<T>(target: T, source: Partial<T>): T {
  const result = { ...target };
  for (const key in source) {
    if (source[key] !== undefined) {
      if (
        typeof source[key] === 'object' &&
        source[key] !== null &&
        !Array.isArray(source[key])
      ) {
        (result as any)[key] = deepMerge(
          (result as any)[key] || {},
          source[key] as any
        );
      } else {
        (result as any)[key] = source[key];
      }
    }
  }
  return result;
}

function loadConfig(): SyncConfig {
  const configPath = path.join(configDir, 'opencode-sync.jsonc');

  try {
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf-8');

      const jsonContent = content
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/^\s*\/\*[\s\S]*?\*\//gm, '');

      const userConfig = JSON.parse(jsonContent);

      return deepMerge(defaultConfig, userConfig);
    }
  } catch (e) {
    console.error('Failed to load sync config:', e);
  }

  return defaultConfig;
}

function saveConfig(config: SyncConfig): void {
  const configPath = path.join(configDir, 'opencode-sync.jsonc');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

async function runGit(
  cwd: string,
  args: string[]
): Promise<{ stdout: string; stderr: string; code: number }> {
  const proc = Bun.spawn(['git', ...args], { cwd });

  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();

  const code = await proc.exited;

  return { stdout, stderr, code };
}

async function encryptFile(
  inputPath: string,
  outputPath: string,
  publicKey: string
): Promise<void> {
  const cmd = `age -p -o "${outputPath}" "${publicKey}" < "${inputPath}"`;
  const proc = Bun.spawn(['bash', '-c', cmd]);

  await proc.exited;
}

async function decryptFile(
  inputPath: string,
  outputPath: string,
  identityFile: string
): Promise<void> {
  const cmd = `age -d -i "${identityFile}" "${inputPath}" > "${outputPath}"`;
  const proc = Bun.spawn(['bash', '-c', cmd]);

  await proc.exited;
}

function getSyncRepoDir(): string {
  return path.join(dataDir, 'opencode-sync');
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

async function syncInit(
  client: any,
  token: string,
  repoUrl?: string
): Promise<string> {
  let config = loadConfig();

  // Allow passing repo URL as argument or use config
  if (repoUrl) {
    config.git.remote = repoUrl;
  }

  if (!config.git.remote) {
    throw new Error(
      "Git remote not configured. Set 'git.remote' in opencode-sync.jsonc or pass as argument: /sync-init <token> <repo-url>"
    );
  }

  if (!config.age.publicKey) {
    throw new Error(
      "Age public key not configured. Set 'age.publicKey' in opencode-sync.jsonc"
    );
  }

  const repoDir = getSyncRepoDir();

  if (fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error('Sync repo already exists. Run /sync-pull or /sync-push.');
  }

  ensureDir(repoDir);

  const remote = config.git.remote.replace(
    'https://',
    `https://oauth2:${token}@`
  );

  // Clone the existing repo
  await runGit(repoDir, ['clone', remote, '.']);

  // Check if branch exists, create if needed
  const branchExists = await runGit(repoDir, [
    'rev-parse',
    '--verify',
    config.git.branch
  ]);

  if (branchExists.code !== 0) {
    await runGit(repoDir, ['checkout', '-b', config.git.branch]);
  } else {
    await runGit(repoDir, ['checkout', config.git.branch]);
  }

  config.git.token = token;

  saveConfig(config);

  // Push initial data if repo is empty
  await syncPush(config, repoDir);

  return 'Sync repository linked and initialized with local data.';
}

async function syncLink(
  client: any,
  token: string,
  repoUrl?: string
): Promise<string> {
  let config = loadConfig();

  if (repoUrl) {
    config.git.remote = repoUrl;
    config.git.token = token;

    saveConfig(config);
  }

  if (!config.git.remote) {
    throw new Error(
      'No remote configured. Provide repo URL or configure in opencode-sync.jsonc'
    );
  }

  const repoDir = getSyncRepoDir();

  if (fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error('Sync repo already exists. Run /sync-pull instead.');
  }

  ensureDir(repoDir);

  const remote = config.git.remote.replace(
    'https://',
    `https://oauth2:${config.git.token || token}@`
  );

  await runGit(repoDir, ['clone', remote, '.']);
  await runGit(repoDir, ['checkout', config.git.branch]);

  await syncPull(config, repoDir);

  return 'Sync repository linked and content pulled.';
}

async function syncPull(config: SyncConfig, repoDir: string): Promise<string> {
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error(
      'Not a git repository. Run /sync-init or /sync-link first.'
    );
  }

  const identityFile = config.age.keyFile;
  if (!fs.existsSync(identityFile)) {
    throw new Error(`Age key file not found at ${identityFile}`);
  }

  const tempDir = path.join(repoDir, '.temp-sync');
  ensureDir(tempDir);

  await runGit(repoDir, ['pull', 'origin', config.git.branch]);

  const encryptedFiles = [
    'config/opencode.json.age',
    'data/auth.json.age',
    'data/mcp-auth.json.age',
    'data/sessions.tar.age'
  ];

  for (const encFile of encryptedFiles) {
    const encPath = path.join(repoDir, encFile);
    if (fs.existsSync(encPath)) {
      const decryptedName = encFile.replace('.age', '');
      const decryptedPath = path.join(tempDir, decryptedName);

      ensureDir(path.dirname(decryptedPath));

      try {
        await decryptFile(encPath, decryptedPath, identityFile);

        if (decryptedName === 'data/sessions.tar') {
          const extractDir = dataDir;
          const tarProc = Bun.spawn([
            'tar',
            '-xf',
            decryptedPath,
            '-C',
            extractDir
          ]);
          await tarProc.exited;
        } else if (decryptedName === 'config/opencode.json') {
          const targetPath = path.join(configDir, 'opencode.json');
          fs.copyFileSync(decryptedPath, targetPath);
        } else if (decryptedName === 'data/auth.json') {
          const targetPath = path.join(dataDir, 'auth.json');
          fs.copyFileSync(decryptedPath, targetPath);
        } else if (decryptedName === 'data/mcp-auth.json') {
          const targetPath = path.join(dataDir, 'mcp-auth.json');
          fs.copyFileSync(decryptedPath, targetPath);
        }
      } catch (e) {
        console.error(`Failed to decrypt ${encFile}:`, e);
      }
    }
  }

  const stateModel = path.join(repoDir, 'state/model.json');

  if (fs.existsSync(stateModel) && config.sync.includeState) {
    const targetPath = path.join(stateDir, 'model.json');

    fs.copyFileSync(stateModel, targetPath);
  }

  fs.rmSync(tempDir, { recursive: true, force: true });

  return 'Changes pulled and decrypted successfully.';
}

async function syncPush(config: SyncConfig, repoDir: string): Promise<string> {
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error(
      'Not a git repository. Run /sync-init or /sync-link first.'
    );
  }

  const publicKey = config.age.publicKey;
  if (!publicKey) {
    throw new Error('Age public key not configured');
  }

  const tempDir = path.join(repoDir, '.temp-sync');
  ensureDir(tempDir);

  if (config.sync.includeConfig) {
    const configSource = path.join(configDir, 'opencode.json');

    if (fs.existsSync(configSource)) {
      const encDest = path.join(tempDir, 'config/opencode.json.age');
      ensureDir(path.dirname(encDest));
      await encryptFile(configSource, encDest, publicKey);
    }
  }

  if (config.sync.includeSecrets) {
    const authSource = path.join(dataDir, 'auth.json');

    if (fs.existsSync(authSource)) {
      const encDest = path.join(tempDir, 'data/auth.json.age');

      ensureDir(path.dirname(encDest));

      await encryptFile(authSource, encDest, publicKey);
    }

    const mcpAuthSource = path.join(dataDir, 'mcp-auth.json');

    if (fs.existsSync(mcpAuthSource)) {
      const encDest = path.join(tempDir, 'data/mcp-auth.json.age');

      ensureDir(path.dirname(encDest));

      await encryptFile(mcpAuthSource, encDest, publicKey);
    }
  }

  if (config.sync.includeSessions) {
    const sessionsDir = path.join(dataDir, 'storage', 'session');

    if (fs.existsSync(sessionsDir)) {
      const tarPath = path.join(tempDir, 'data/sessions.tar');
      const tarProc = Bun.spawn([
        'tar',
        '-cf',
        tarPath,
        '-C',
        dataDir,
        'storage/session',
        'storage/message',
        'storage/part'
      ]);

      await tarProc.exited;

      const encDest = path.join(tempDir, 'data/sessions.tar.age');

      await encryptFile(tarPath, encDest, publicKey);
    }
  }

  if (config.sync.includeState) {
    const modelFavorites = path.join(stateDir, 'model.json');

    if (fs.existsSync(modelFavorites)) {
      const targetPath = path.join(tempDir, 'state/model.json');

      ensureDir(path.dirname(targetPath));

      fs.copyFileSync(modelFavorites, targetPath);
    }
  }

  const files = [
    'config/opencode.json.age',
    'data/auth.json.age',
    'data/mcp-auth.json.age',
    'data/sessions.tar.age',
    'state/model.json'
  ];

  for (const file of files) {
    const src = path.join(tempDir, file);
    const dest = path.join(repoDir, file);

    if (fs.existsSync(src)) {
      ensureDir(path.dirname(dest));
      fs.copyFileSync(src, dest);
    }
  }

  fs.rmSync(tempDir, { recursive: true, force: true });

  await runGit(repoDir, ['add', '-A']);
  const statusResult = await runGit(repoDir, ['status', '--porcelain']);

  if (!statusResult.stdout.trim()) {
    return 'No changes to push.';
  }

  const date = new Date().toISOString();
  await runGit(repoDir, ['commit', '-m', `Sync: ${date}`]);
  await runGit(repoDir, ['push', 'origin', config.git.branch]);

  return 'Changes encrypted and pushed successfully.';
}

async function syncStatus(client: any): Promise<string> {
  const repoDir = getSyncRepoDir();

  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    return 'Sync not initialized. Run /sync-init or /sync-link first.';
  }

  const config = loadConfig();

  let status = `Sync Status\n`;
  status += `==========\n`;
  status += `Remote: ${config.git.remote || 'Not configured'}\n`;
  status += `Branch: ${config.git.branch}\n`;
  status += `Age Key: ${fs.existsSync(config.age.keyFile) ? '✓ Found' : '✗ Not found'}\n\n`;

  const gitStatus = await runGit(repoDir, ['status', '--porcelain']);
  status += `Uncommitted changes: ${gitStatus.stdout.trim() ? 'Yes' : 'No'}\n`;

  return status;
}

export const OpencodeSyncPlugin = async (ctx: any) => {
  return {
    'tui.command.execute': async (input: any, output: any) => {
      const command = output.command;
      const args = output.args;

      if (command === 'sync-init') {
        const token = args._?.[0] || process.env.FORGEJO_TOKEN;

        if (!token) {
          throw new Error(
            'Forgejo token required. Usage: /sync-init <token> [repo-url] or set FORGEJO_TOKEN env var'
          );
        }

        const repoUrl = args._?.[1];

        return await syncInit(ctx.client, token, repoUrl);
      }

      if (command === 'sync-link') {
        const token = args._?.[0] || process.env.FORGEJO_TOKEN;

        if (!token) {
          throw new Error(
            'Forgejo token required. Usage: /sync-link <token> [repo-url]'
          );
        }

        const repoUrl = args._?.[1];

        return await syncLink(ctx.client, token, repoUrl);
      }

      if (command === 'sync-pull') {
        const config = loadConfig();

        if (!config.git.token && !process.env.FORGEJO_TOKEN) {
          throw new Error(
            'Forgejo token required. Set in config or FORGEJO_TOKEN env var'
          );
        }

        return await syncPull(config, getSyncRepoDir());
      }

      if (command === 'sync-push') {
        const config = loadConfig();

        if (!config.git.token && !process.env.FORGEJO_TOKEN) {
          throw new Error(
            'Forgejo token required. Set in config or FORGEJO_TOKEN env var'
          );
        }

        return await syncPush(config, getSyncRepoDir());
      }

      if (command === 'sync-status') {
        return await syncStatus(ctx.client);
      }
    }
  };
};

export default OpencodeSyncPlugin;
