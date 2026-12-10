# Security

To report a vulnerability, use GitHub private vulnerability reporting on the
repository that hosts this crate: open the repository's "Security" tab and
choose "Report a vulnerability". Please do not open a public issue for a
security problem.

If that option is not available, open an issue that asks for a private
contact, and do not include details of the problem in it.

The crate has no `unsafe` code and does no file or network access of its own.
It prints text that may come from outside the tool, such as a repository's
names or a service's messages, on a terminal. The most useful reports are text
that gets past `safe`, `safe_line` or an error line with a terminal control
(an escape that moves the cursor, recolours the terminal or sets its title),
a `--json` document that is not valid JSON or carries a duplicate envelope key,
and a panic on input. Please include the text or command line that shows the
problem.

Only the latest released version gets fixes.
