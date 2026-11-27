# Sourced by each bin/ shim but factory-briefing, after it sets tool=<its name> (R89):
#
#   tool=factory-config; . "$here/../src/lib/need-node.sh"
#
# With no node on the PATH, or one older than 26.3, it prints one line on stderr,
# "<tool>: needs Node 26.3 or newer on the PATH (found <version>|none)", and exits 69, so the owner
# reads that instead of a loader error. Otherwise it returns, and the shim runs node. POSIX sh,
# using only builtins: the version is read with parameter expansions, so a PATH without the usual
# programs still gets this line.

need_node_found=$(node --version 2>/dev/null) || need_node_found=
need_node_found=${need_node_found#v}
need_node_major=${need_node_found%%.*}
need_node_minor=${need_node_found#*.}
need_node_minor=${need_node_minor%%.*}
need_node_ok=no
case $need_node_found in
*.*)
  case $need_node_major$need_node_minor in
  '' | *[!0-9]*) ;;
  *)
    if [ "$need_node_major" -gt 26 ] || { [ "$need_node_major" -eq 26 ] && [ "$need_node_minor" -ge 3 ]; }; then
      need_node_ok=yes
    fi
    ;;
  esac
  ;;
esac
if [ "$need_node_ok" != yes ]; then
  printf '%s: needs Node 26.3 or newer on the PATH (found %s)\n' "$tool" "${need_node_found:-none}" >&2
  exit 69
fi
unset need_node_found need_node_major need_node_minor need_node_ok
