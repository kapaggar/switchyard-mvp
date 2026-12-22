# The sample network must be replaced with the approved client subnets.
allow 10.23.0.0/24;
deny all;
if ($ssl_server_name != $host) { return 421; }
access_log off;
error_log /dev/null;
ssl_protocols TLSv1.2 TLSv1.3;
limit_req zone=switchyard burst=100 nodelay;
limit_req_status 429;
client_body_buffer_size 1m;
client_body_timeout 5s;
client_header_timeout 5s;
proxy_http_version 1.1;
proxy_request_buffering off;
proxy_buffering off;
proxy_max_temp_file_size 0;
proxy_set_header Host $http_host;
proxy_set_header Connection "";
proxy_set_header X-Forwarded-For "";
proxy_set_header Forwarded "";
proxy_set_header X-Real-IP "";
proxy_next_upstream off;
proxy_connect_timeout 2s;
add_header Strict-Transport-Security "max-age=2592000" always;
