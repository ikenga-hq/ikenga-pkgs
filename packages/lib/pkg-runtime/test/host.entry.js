// The host side of the offline test: mounts a pkg page the way the shell does
// (srcdoc iframe, MCP Apps bridge) and answers every host call with no rows.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

window.mountPkg = (html, sandbox) => {
  window.host = { initialized: false, calls: [] };
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', sandbox);
  iframe.addEventListener('load', async () => {
    const bridge = new AppBridge(
      null,
      { name: 'offline-test', version: '1.0.0' },
      { serverTools: {}, openLinks: {} },
      { hostContext: { theme: 'light' } },
    );
    bridge.oncalltool = async ({ name }) => {
      window.host.calls.push(name);
      return { content: [], structuredContent: { ok: true, rows: [] } };
    };
    bridge.addEventListener('initialized', () => {
      window.host.initialized = true;
    });
    await bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
  });
  iframe.srcdoc = html;
  document.body.append(iframe);
};
