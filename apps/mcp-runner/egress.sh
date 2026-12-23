#!/bin/sh
# Point d'entrée de l'image murphy-mcp-runner, avant le runner : les serveurs locaux (uid 20001 à
# 20003) ne sortent que vers internet. Dans l'espace réseau du conteneur, leurs paquets vers le
# réseau local, la machine, les réseaux de Docker (murphy, l'API du runner), le bouclage et les
# adresses réservées sont refusés ; seul le DNS de Docker (127.0.0.11) leur reste ouvert. Les règles
# posées, le runner est lancé sans NET_ADMIN ni SETPCAP, retirés de son ensemble limite : ni lui ni
# un serveur ne peuvent plus les changer. Une règle qui échoue arrête tout (`set -e`) : jamais de
# serveur sans filtre.
set -eu

SERVERS=20001-20003

# IPv4 : « ce réseau », privés (RFC 1918), CGNAT, bouclage, lien local, réservés, documentation,
# bancs d'essai, multicast et futurs usages.
V4="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24
192.0.2.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4"

# IPv6 : non spécifiée et bouclage, IPv4 cachées dans IPv6 (mappées, NAT64), privées (ULA), lien
# local, site local, documentation, multicast.
V6="::/127 ::ffff:0:0/96 64:ff9b::/96 64:ff9b:1::/48 fc00::/7 fe80::/10 fec0::/10 2001:db8::/32
ff00::/8"

iptables -w -A OUTPUT -m owner --uid-owner "$SERVERS" -d 127.0.0.11 -j ACCEPT
for net in $V4; do
  iptables -w -A OUTPUT -m owner --uid-owner "$SERVERS" -d "$net" \
    -j REJECT --reject-with icmp-admin-prohibited
done

# Sans IPv6 dans le noyau, rien à filtrer : aucun paquet IPv6 ne sort.
if [ -e /proc/net/if_inet6 ]; then
  for net in $V6; do
    ip6tables -w -A OUTPUT -m owner --uid-owner "$SERVERS" -d "$net" \
      -j REJECT --reject-with icmp6-adm-prohibited
  done
fi

exec setpriv --bounding-set -net_admin,-setpcap -- "$@"
