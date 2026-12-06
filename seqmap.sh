#!/bin/zsh
# Sequence diagram of the call path between two methods of a Java, Kotlin, Python or C++ project (PlantUML). Needs Node 18+.
#   ./seqmap.sh --start OrdersController.finalizeOrder --end OrderRepository.save --repo ~/code/shop
#   ./seqmap.sh --help
exec node "${0:A:h}/seqmap/cli.js" "$@"
