from django.conf import settings
from django.urls import include, path
from django.views.static import serve

urlpatterns = [path("api/", include("plans.urls"))]

if settings.DEBUG:
    urlpatterns += [path("media/<path:path>", serve, {"document_root": settings.MEDIA_ROOT})]
