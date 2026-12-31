# Quackback CLI

Use Quackback from your terminal or a CI job. Find feedback, check support tickets and manage help articles. You can also inspect an export on your computer before you sign in.

## Install the public preview

You need Node.js 22.13 or newer.

```sh
npm install -g @quackback/cli@next
quackback --version
```

Use Quackback server v0.19.0 or newer for all commands. On older servers, the CLI tells you when a required API operation is missing. Run `quackback version` after signing in to check both versions.

## Sign in

```sh
quackback auth login
```

Choose your hosting option and enter your workspace URL. Check the address before you approve access in your browser or enter a personal API key.

## Five commands to try

```sh
quackback auth status
quackback posts list --sort votes --limit 5
quackback inbox list --limit 5
quackback articles list --limit 5
quackback commands --search "import"
```

## Use in CI

Set both variables in the same step. Set `QUACKBACK_URL` to your workspace origin, such as `https://feedback.example.org`. Supply `QUACKBACK_API_KEY` from your CI secret store. Use a key with read access to feedback for this example.

```sh
quackback posts list --sort votes --limit 3 --no-input --json
```

## Where keys are stored

- Profiles use macOS Keychain, Linux Secret Service or a file encrypted for your Windows account.
- On macOS and Linux, `auth login --store file` saves the key in plain text. Anyone who can read the file can use it.
- The CLI does not save keys supplied through the environment.

## Command stability

- **Supported** commands keep working within a minor version.
- **Preview** commands may change their inputs or output.
- **Experimental** commands may change or disappear.

Run `quackback commands --json` to see the stability of each command.

## Get help

Run `quackback --help` or add `--help` to a command. See the [full reference](https://github.com/QuackbackIO/quackback/blob/main/packages/cli/docs/reference.md) for examples and troubleshooting. [Report a problem](https://github.com/QuackbackIO/quackback/issues) with the output of `quackback --version`. Leave out keys and private data.
