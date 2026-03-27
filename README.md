# opencode-sync-selfhosted

An OpenCode plugin for syncing config, sessions, and state to a self-hosted Forgejo/Gitea Git server with age encryption.

## Features

- **Self-hosted Git**: Sync to your own Forgejo/Gitea server
- **Age encryption**: Sensitive files (auth tokens, sessions) are encrypted before push
- **Full sync**: Config, sessions, state, and skills
- **Slash commands**: `/sync-init`, `/sync-link`, `/sync-pull`, `/sync-push`, `/sync-status`

## Requirements

- `age` - Encryption tool
- `git` - Version control
- `bash` - Shell for running commands
- Access to a Forgejo/Gitea server

## Installation

1. Install `age`:

   ```bash
   # macOS
   brew install age

   # Linux
   sudo apt install age

   # Windows (via WSL or scoop)
   scoop install age
   ```

2. Generate an age key:

   ```bash
   age-keygen -o ~/.config/opencode/opencode-age.key
   ```

   This will output your public key - save it for the config step.

3. Enable the plugin in OpenCode config:

   Add to `~/.config/opencode/opencode.json`:

   ```json
   {
     "plugin": ["opencode-sync-selfhosted"]
   }
   ```

4. Configure the plugin:

   Create `~/.config/opencode/opencode-sync.jsonc`:

   ```jsonc
   {
     "git": {
       "remote": "https://forgejo.yourdomain.com/your-user/opencode-sync.git",
       "branch": "main",
     },
     "age": {
       "keyFile": "~/.config/opencode/opencode-age.key",
       "publicKey": "age1abc123...", // Your public key from step 2
     },
     "sync": {
       "includeConfig": true,
       "includeSessions": true,
       "includeSecrets": true,
       "includeState": true,
       "includeSkills": false,
     },
     "autoSync": false,
   }
   ```

## Usage

### First Machine (Initialize)

1. Create an empty repository on your Forgejo/Gitea server:

   - Go to your Forgejo instance
   - Create a new repository (e.g., `opencode-sync`)
   - **Important**: Create it EMPTY (no README, no .gitignore)

2. Create a personal access token on your Forgejo/Gitea server with `repo` permissions.

3. Run the initialization command:

   ```
   /sync-init <your-token> https://forgejo.yourdomain.com/your-user/opencode-sync.git
   ```

   Or set the token as an environment variable and pass the repo URL:

   ```
   export FORGEJO_TOKEN="your-token"
   /sync-init $FORGEJO_TOKEN https://forgejo.yourdomain.com/your-user/opencode-sync.git
   ```

   You can also configure the remote in `opencode-sync.jsonc` and run:

   ```
   /sync-init <your-token>
   ```

   This will:

   - Clone your empty repository
   - Encrypt and push your local config and data

### Additional Machines (Link)

1. Copy the age key file to the new machine:

   ```bash
   scp ~/.config/opencode/opencode-age.key new-machine:~/.config/opencode/opencode-age.key
   ```

2. Run the link command:

   ```
   /sync-link <your-token> https://forgejo.yourdomain.com/your-user/opencode-sync.git
   ```

   Or if the remote is already configured:

   ```
   /sync-link <your-token>
   ```

### Daily Usage

| Command        | Description                              |
| -------------- | ---------------------------------------- |
| `/sync-push`   | Encrypt and push local changes to remote |
| `/sync-pull`   | Pull and decrypt remote changes          |
| `/sync-status` | Show sync status                         |

## Synced Data

| Source                                     | Destination                | Encrypted? |
| ------------------------------------------ | -------------------------- | ---------- |
| `~/.config/opencode/opencode.json`         | `config/opencode.json.age` | Yes        |
| `~/.local/share/opencode/auth.json`        | `data/auth.json.age`       | Yes        |
| `~/.local/share/opencode/mcp-auth.json`    | `data/mcp-auth.json.age`   | Yes        |
| `~/.local/share/opencode/storage/session/` | `data/sessions.tar.age`    | Yes        |
| `~/.local/state/opencode/model.json`       | `state/model.json`         | No         |

## Security Notes

- The age key file (`~/.config/opencode/opencode-age.key`) contains your secret key - keep it safe!
- Back up your key securely - if lost, encrypted data cannot be recovered
- Copy this key file manually to each machine you want to sync
- The public key in config is used for encryption; it can be shared freely

## Troubleshooting

### "Age key file not found"

Ensure the key file exists at the path specified in `keyFile` (default: `~/.config/opencode/opencode-age.key`)

### "Permission denied" when pushing

Check that your Forgejo token has `repo` write permissions

### "Not a git repository"

Run `/sync-init` first to link the sync repository

## License

MIT
