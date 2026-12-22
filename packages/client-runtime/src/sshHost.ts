// A host the desktop app hands ssh as its destination, as `example` or `user@example`. One starting
// with `-` would be read as an option, such as -oProxyCommand. The page checks typed hosts by this
// and main checks every route by it again.
export const isSshHost = (host: string) => /^[A-Za-z0-9_.@:[\]%-]+$/.test(host) && !host.startsWith("-");
