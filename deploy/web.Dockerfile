# The editor as static files behind nginx (optional: GitHub Pages works as well).
FROM nginx:1.27-alpine
COPY index.html /usr/share/nginx/html/
COPY app /usr/share/nginx/html/app
COPY core /usr/share/nginx/html/core
COPY vendor /usr/share/nginx/html/vendor
RUN printf 'types { application/x-protobuf pbf; }\n' > /etc/nginx/conf.d/pbf.types \
 && sed -i 's#include       /etc/nginx/mime.types;#include       /etc/nginx/mime.types;\n    include /etc/nginx/conf.d/pbf.types;#' /etc/nginx/nginx.conf
