from django.urls import path

from . import api

urlpatterns = [
    path("health", api.health),
    path("demo", api.demo),
    path("projects", api.create_project),
    path("projects/<uuid:pid>", api.project_detail),
    path("projects/<uuid:pid>/media", api.upload_media),
    path("projects/<uuid:pid>/media/<int:mid>", api.delete_media),
    path("projects/<uuid:pid>/analyze", api.analyze),
    path("projects/<uuid:pid>/furniture", api.furniture_list),
    path("projects/<uuid:pid>/furniture/<str:key>", api.furniture_item),
    path("jobs/<uuid:jid>", api.job_detail),
]
