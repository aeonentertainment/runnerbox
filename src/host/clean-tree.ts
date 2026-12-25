// The Perl run-job cleans with, because find and rm work with whole paths and can give up on a deep
// tree, and rm then still says it succeeded. This moves through folders with chdir, so no path grows
// long. It never follows a link or leaves the filesystem it started on, checks that each folder it
// enters is the one it looked at, and stops if one isn't. It has no single quote, so it can sit
// inside one in the script.
//   empty DIR...           removes everything under each DIR, keeping DIR
//   own UID DIR...         removes what UID owns under each DIR, and everything inside a folder UID
//                          owns, whoever owns it; it skips other accounts' folders UID can't enter
//   left DIR KEPT...       prints the first entry under DIR, and exits 1. A KEPT path, relative to
//                          DIR, may stay only if removing it fails for want of permission alone,
//                          as with folders macOS keeps from root; it prints "kept: PATH" then
//   owned UID DIR...       prints the first entry UID owns under each DIR, and exits 1, skipping the
//                          same folders own does
// A check that can't read a folder, or a tree that changed under it, exits 2, so it fails closed.
// Names are printed with control characters as ?, so a file's name can't write to the log.
export const CLEAN_TREE = String.raw`
use strict; use warnings; no warnings "recursion"; use Fcntl qw(:mode);
my ($how, @rest) = @ARGV;
my ($uid, @kept, @tops) = (-1);
if ($how eq "empty") { @tops = @rest }
elsif ($how eq "own" || $how eq "owned") { ($uid, @tops) = @rest }
elsif ($how eq "left") { my $top; ($top, @kept) = @rest; @tops = ($top) }
else { die "clean-tree: no such command: $how\n" }
my ($top, $dev, @stack);
sub id { my @s = lstat(shift); return @s ? "$s[0]:$s[1]" : "" }
sub shown { my $name = shift; $name =~ s/[[:cntrl:]]/?/g; return $name }
sub where { my @p = map { shown($_) } ($top, @stack, @_); return join("/", @p) if @p <= 8; return join("/", @p[0 .. 4], "...", @p[-2, -1]) }
sub stop { print where(), ": ", shift, "\n"; exit 2 }
sub found { print where(shift), "\n"; exit 1 }
sub enter {
  my ($name, $want) = @_;
  chdir($name) or return 0;
  push @stack, $name;
  id(".") eq $want or stop("changed while it was cleaned");
  return 1;
}
sub leave {
  my $here = shift;
  chdir("..") or stop("cannot go back up");
  pop @stack;
  id(".") eq $here or stop("changed while it was cleaned");
}
sub names {
  opendir(my $dh, ".") or return;
  my @names = grep { $_ ne "." && $_ ne ".." } readdir($dh);
  closedir($dh);
  return \@names;
}
# A folder of another account that UID cannot enter holds nothing of its.
sub closed { my @st = @_; return $uid >= 0 && $st[4] != $uid && !($st[2] & 0011) }
# A job can lock a file or a folder with chflags uchg or uappnd, which stops even root removing it
# or anything in it. Root can clear those, from the entry and the folder holding it.
# Set when something could not be removed for a reason other than permission.
my $stuck = 0;
sub denied { return $!{EPERM} || $!{EACCES} }
sub remove {
  my ($name, $dir) = @_;
  return 1 if $dir ? rmdir($name) : unlink($name);
  system("chflags", "-h", "nouchg,nouappnd", $name, ".");
  return 1 if $dir ? rmdir($name) : unlink($name);
  $stuck = 1 unless denied() || ($dir && $!{ENOTEMPTY});
  return 0;
}
# Inside a folder of the job user, or with empty, everything goes, a hard link to a file of another
# account included: only that name goes, and the file stays wherever else it is linked.
sub clear {
  my $all = shift;
  my $here = id(".");
  my $names = names() or return 0;
  my $empty = 1;
  for my $name (@$names) {
    my @st = lstat($name) or next;
    my $mine = $all || $st[4] == $uid;
    if (S_ISDIR($st[2]) && $st[0] == $dev) {
      if (!$mine && closed(@st)) { $empty = 0; next }
      if (!enter($name, "$st[0]:$st[1]")) { $stuck = 1 unless denied(); $empty = 0; next }
      my $cleared = clear($mine);
      leave($here);
      $empty = 0 unless $mine && $cleared && remove($name, 1);
    } elsif ($mine && !S_ISDIR($st[2])) {
      $empty = 0 unless remove($name, 0);
    } else {
      $empty = 0;
    }
  }
  return $empty;
}
# A KEPT folder: what can go inside it does, and it may stay only if the rest failed for permission.
sub keep {
  my ($name, $here, @st) = @_;
  $stuck = 0;
  if (enter($name, "$st[0]:$st[1]")) {
    clear(1);
    leave($here);
  } else {
    $stuck = 1 unless denied();
  }
  return if !lstat($name) || remove($name, 1);
  found($name) if $stuck;
  print "kept: ", where($name), "\n";
}
sub look {
  my $here = id(".");
  my $names = names() or stop("cannot read: $!");
  for my $name (@$names) {
    my @st = lstat($name) or next;
    my $dir = S_ISDIR($st[2]);
    if ($how eq "left") {
      my $path = @stack < 3 ? join("/", @stack, $name) : "";
      if ($path ne "" && grep { $path eq $_ } @kept) {
        keep($name, $here, @st);
        next;
      }
      found($name) unless $dir && $path ne "" && grep { index($_, "$path/") == 0 } @kept;
    } elsif ($st[4] == $uid) {
      found($name);
    }
    next unless $dir && $st[0] == $dev && !closed(@st);
    enter($name, "$st[0]:$st[1]") or stop("cannot enter " . shown($name) . ": $!");
    look();
    leave($here);
  }
}
for my $each (@tops) {
  ($top, @stack) = ($each);
  my @st = lstat($top) or next;
  S_ISDIR($st[2]) or stop("is not a folder");
  $dev = $st[0];
  chdir($top) or stop("cannot enter: $!");
  id(".") eq "$st[0]:$st[1]" or stop("changed while it was cleaned");
  if ($how eq "empty") { clear(1) } elsif ($how eq "own") { clear(0) } else { look() }
}
`;
