// Stand in for a system executable, including its stdin pipe and exit status.
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'

const [program, ...args] = process.argv.slice(2)
const input = readFileSync(0, 'utf8')
appendFileSync('calls', JSON.stringify({ program, args, input }) + '\n')
if (existsSync('denied') && input) {
  process.stderr.write(input)
  process.exit(1)
}

if (program === '/usr/bin/security') {
  const login = '/Users/Test User/Library/Keychains/login.keychain-db'
  if (args[0] === 'login-keychain') {
    process.stdout.write('    "' + login + '"\n')
  } else if (args[0] === '-i') {
    const match =
      /^add-generic-password -s quackback-cli -a ([a-f0-9]+) -w ([a-zA-Z0-9+/=]+) "([^"]+)"\n$/.exec(
        input
      )
    if (!match || match[3] !== login || input.length >= 4096) process.exit(1)
    writeFileSync(match[1], match[2], { flag: 'wx' })
  } else {
    const account = args[args.indexOf('-a') + 1]
    if (args.at(-1) !== login || !existsSync(account)) process.exit(44)
    if (args[0] === 'find-generic-password')
      process.stdout.write(existsSync('corrupt') ? 'Cg==' : readFileSync(account) + '\n')
    else if (args[0] === 'delete-generic-password') unlinkSync(account)
    else process.exit(1)
  }
} else {
  const command = args.at(-1)
  const binding = command.match(/[a-f0-9]{64}/)?.[0]
  if (!binding) process.exit(1)
  if (command.includes('::Protect(')) {
    process.stdout.write(
      Buffer.from(binding + input)
        .reverse()
        .toString('base64')
    )
  } else {
    const value = Buffer.from(input, 'base64').reverse().toString()
    if (!value.startsWith(binding)) process.exit(1)
    process.stdout.write(value.slice(binding.length))
  }
}
