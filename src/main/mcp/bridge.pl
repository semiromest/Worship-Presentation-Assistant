#!/usr/bin/perl
# Connects Claude Desktop (stdio) to the app's local MCP server. Uses only what macOS includes.
# The tool list is stored next to this file, so Claude Desktop can start before the app.
# Only protocol messages may be written to stdout. Keep this file ASCII.
use strict;
use warnings;
use File::Basename qw(dirname);
use HTTP::Tiny;
use JSON::PP;

binmode(STDIN);
binmode(STDOUT);
$| = 1;

my $dir = dirname(__FILE__);
my $json = JSON::PP->new->utf8->allow_nonref;

sub read_text {
    my ($name) = @_;
    open(my $file, '<:raw', "$dir/$name") or die "Cannot read $name\n";
    local $/;
    my $text = <$file>;
    close($file);
    return $text;
}

my $url = read_text('url.txt');
$url =~ s/\s+//g;
my $server = read_text('server.json');
$server =~ s/^\s*\{//;
my $tools = read_text('tools.json');
my @protocols = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05');
my $offline = 'Worship Presentation Assistant is not reachable. Ask the user to open the app and turn on the AI connection (MCP) in Settings.';
my $lost = 'The connection to the app was lost. Check get_presentation before trying again.';

sub send_result { my ($id, $result) = @_; print qq({"jsonrpc":"2.0","id":$id,"result":$result}\n); }
sub send_error { my ($id, $code, $text) = @_; print qq({"jsonrpc":"2.0","id":$id,"error":{"code":$code,"message":"$text"}}\n); }
sub send_tool_error { my ($id, $text) = @_; send_result($id, qq({"content":[{"type":"text","text":"$text"}],"isError":true})); }

sub post {
    my ($body, $timeout) = @_;
    # Never send local requests through a system proxy.
    my $http = HTTP::Tiny->new(timeout => $timeout, http_proxy => undef, proxy => undef, keep_alive => 0);
    return $http->request('POST', $url, {
        headers => {
            'Content-Type' => 'application/json',
            'Accept' => 'application/json, text/event-stream',
            'MCP-Protocol-Version' => '2025-11-25',
        },
        content => $body,
    });
}

while (defined(my $line = <STDIN>)) {
    $line =~ s/\s+\z//;
    next if $line eq '';
    my $message = eval { $json->decode($line) };
    if (ref($message) ne 'HASH') { send_error('null', -32700, 'Parse error'); next; }
    my $method = $message->{method};
    # Notifications and client responses need no answer.
    next if !defined($message->{id}) || !defined($method);
    my $id = $json->encode($message->{id});

    if ($method eq 'initialize') {
        my $asked = ref($message->{params}) eq 'HASH' ? ($message->{params}{protocolVersion} // '') : '';
        my ($version) = grep { $_ eq $asked } @protocols;
        $version //= $protocols[0];
        send_result($id, qq({"protocolVersion":"$version",) . $server);
        # Lets the app show which client is connected; it does not matter if the app is closed.
        post($line, 2);
    }
    elsif ($method eq 'ping') { send_result($id, '{}'); }
    elsif ($method eq 'tools/list') { send_result($id, $tools); }
    elsif ($method eq 'tools/call') {
        my $response = post($line, 30);
        my $content = $response->{content} // '';
        if ($response->{success} && ref(eval { $json->decode($content) }) eq 'HASH') {
            $content =~ s/\s+\z//;
            print "$content\n";
        }
        # After a timeout or a dropped connection the slides may already be there.
        elsif ($response->{status} == 599 && $content =~ /^Could not connect/) { send_tool_error($id, $offline); }
        else { send_tool_error($id, $lost); }
    }
    else { send_error($id, -32601, 'Method not found'); }
}
