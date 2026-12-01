// The old address imatpath.pages.dev sends visitors to the main domain, keeping the path and ?ref= links.
export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.hostname === "imatpath.pages.dev") {
    url.hostname = "imatpath.app";
    url.protocol = "https:";
    url.port = "";
    return Response.redirect(url.toString(), 301);
  }
  return context.next();
}
