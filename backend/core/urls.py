from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("contacts", views.ContactViewSet, basename="contact")
router.register("devices", views.DeviceViewSet, basename="device")
router.register("vision/history", views.VisionHistoryViewSet, basename="vision-history")
router.register("locations", views.LocationViewSet, basename="location")
router.register("events", views.EventViewSet, basename="event")
router.register("sos", views.SOSViewSet, basename="sos")
router.register("places", views.PlaceViewSet, basename="place")
router.register("cameras", views.CameraViewSet, basename="camera")
router.register("people", views.PersonViewSet, basename="person")

urlpatterns = [
    path("health/", views.health),
    path("auth/register/", views.RegisterView.as_view()),
    path("auth/login/", views.LoginView.as_view()),
    path("auth/logout/", views.LogoutView.as_view()),
    path("auth/me/", views.MeView.as_view()),
    path("dashboard/", views.dashboard),
    path("device/register/", views.device_register),
    path("device/telemetry/", views.DeviceTelemetryView.as_view()),
    path("device/event/", views.DeviceEventView.as_view()),
    path("device/frame/", views.DeviceFrameView.as_view()),
    path("device/poll/", views.DevicePollView.as_view()),
    path("device/live/", views.device_live),
    path("device/live/frame/", views.device_live_frame),
    path("device/commands/", views.DeviceCommandView.as_view()),
    path("device/commands/<int:pk>/", views.DeviceCommandView.as_view()),
    path("track/<str:token>/", views.track_api),
    path("care/<str:token>/", views.care_api),
    path("care-link/", views.CareLinkView.as_view()),
    path("camera/hook/", views.camera_hook),
    path("route/", views.route),
    path("places/search/", views.place_search),
    path("models/<str:kind>/", views.CustomModelView.as_view()),
    path("", include(router.urls)),
    path("vision/<str:task>/", views.VisionView.as_view()),
]
