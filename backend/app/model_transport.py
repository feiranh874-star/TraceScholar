"""TLS-verified model transport that never forwards credentials on redirects."""
import ssl
import urllib.request
import certifi


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def open_model_request(request, *, timeout, context=None):
    opener = urllib.request.build_opener(
        NoRedirect(), urllib.request.HTTPSHandler(context=context or ssl.create_default_context(cafile=certifi.where())),
    )
    return opener.open(request, timeout=timeout)
