from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import include, path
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
] + static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
