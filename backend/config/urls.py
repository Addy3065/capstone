from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path
from django.views.static import serve
from django.views.generic import RedirectView

from core.views import care_page, track_page

admin.site.site_header = "Vision Assist Control Center"
admin.site.site_title = "Vision Assist"

urlpatterns = [
    path("", RedirectView.as_view(url="/admin/")),
    path("admin/", admin.site.urls),
    path("api/", include("core.urls")),
    path("track/<str:token>/", track_page, name="track"),
    path("care/<str:token>/", care_page, name="care"),
    # Uploaded camera frames and face photos. Django's static() helper only works with
    # DEBUG on, so serve them explicitly (the live site runs with DEBUG=False).
    re_path(r"^media/(?P<path>.*)$", serve, {"document_root": settings.MEDIA_ROOT}),
]
