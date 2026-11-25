# Security

## Reporting a vulnerability

Please report vulnerabilities privately, through GitHub's private vulnerability reporting: on the repository's **Security** tab, choose **Report a vulnerability**. It is turned on when the repository becomes public; while it is private, only people with access can see it, and they can tell the maintainer directly. Don't open a public issue for a vulnerability.

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get an answer as soon as it has been looked at.

## Known limits

Workers run as your own macOS account inside a `sandbox-exec` profile, not as a separate user. Some limits of that are known and accepted, such as a worker reading another app's token from your login Keychain, or connecting to your programs' unix sockets. They are listed in the README's [Security model and known limits](README.md#security-model-and-known-limits). A report that shows one of them can be exploited further than described there is welcome.
