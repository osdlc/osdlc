# Security

To report a vulnerability, use GitHub private vulnerability reporting on the
repository that hosts this crate. Open the "Security" tab of the repository and
choose "Report a vulnerability". Do not open a public issue for a
security problem.

If that option is not available, open an issue that asks for a private
contact. Do not include details of the problem in it.

This crate starts programs on behalf of whoever can call its operations. So a
caller of `SessionHost::spawn` can run anything that the host process can run.
An embedder narrows this with the `policy` module (`SpawnPolicy`, `EnvPolicy`).

The most useful reports are:

- a spawn that passes a policy when it should be refused,
- a request that passes the checks of the `http` adapter when it should be
  refused (the checks are loopback peer, `Host`, `Origin`, constant-time token,
  and the grant check of the guarded mode),
- a token that leaks into a URL or a log,
- a panic on client input (a frame, a WebSocket message or an attach reply).

Include the request, the configuration and the policy that show the problem.

The token of the `http` adapter travels over plain HTTP. Use it on loopback, or
behind a guard on a network you trust.

Only the latest released version gets fixes.
