Adds `forgejo` to where a project lives (`RepoView.host.kind`), for a project on a Forgejo server the person declared, whose `name` is the server's host with any port.
A view without the change reads that kind as a closed set, so a home tells it `git` with the host's name alone, which is how every view showed such a project before.
That view offers what it offers for any plain Git host, and the home still opens, checks and merges the project's pull requests.
A home without the change knows no Forgejo server and answers `git` itself.
