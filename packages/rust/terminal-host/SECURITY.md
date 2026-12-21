# Security

To report a vulnerability, use GitHub private vulnerability reporting on the
repository that hosts this crate: open the repository's "Security" tab and
choose "Report a vulnerability". Please do not open a public issue for a
security problem.

If that option is not available, open an issue that asks for a private
contact, and do not include details of the problem in it.

This crate starts programs on behalf of whoever can call its operations, so a
caller of `SessionHost::spawn` can run anything the host process can. The
`policy` module (`SpawnPolicy`, `EnvPolicy`) is how an embedder narrows that.
The most useful reports are a spawn that passes a policy when it should be
refused, a request that passes the `http` adapter's checks (loopback peer,
`Host`, `Origin`, constant-time token, or the guarded mode's grant check) when
it should be refused, a token that leaks into a URL or a log, and a panic on
client input (a frame, a WebSocket message or an attach reply). Please include
the request, the configuration and the policy that show the problem.

The `http` adapter's token travels over plain HTTP. Use it on loopback, or
behind a guard on a network you trust.

Only the latest released version gets fixes.
