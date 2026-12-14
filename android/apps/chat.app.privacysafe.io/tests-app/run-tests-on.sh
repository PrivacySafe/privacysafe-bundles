#!/bin/bash

tester_dir="$(dirname ${BASH_SOURCE[0]})"
data_dir="$tester_dir/test-data_$(date +%Y-%m-%d_%H-%M)"
signup_url="3nweb.net/signup/"
#signup_url="webconference.kwlug.org:7070/signup/"
platform="$1"

# --- SOLUTION: Prevent embedded Deno from seeing package.json ---
export DENO_NO_PACKAGE_JSON=1
# -------------------------------------------------------------

if [ -z "$platform" ]
then
	echo "Platform is not given"
	exit -3
fi

echo
echo "Starting tests on $platform with"
echo "    data directory: $data_dir"
echo "    signup url: $signup_url"
echo

$platform -- --data-dir="$data_dir" --allow-multi-instances --devtools --signup-url=$signup_url --test-stand="$tester_dir/test-setup.json"

test_result=$?

if [ $test_result != 0 ]
then
	echo
	echo Listing logs after test that returned code $test_result
	for log in $(ls $data_dir/util/logs)
	do
		echo
		echo " --- $log ---"
		echo
		cat $data_dir/util/logs/$log
	done
fi

# TEST_LOGS_OUT=<dir> keeps the platform and app logs of this run there:
# the data directory, logs included, is removed right below.
if [ -n "$TEST_LOGS_OUT" ] && [ -d "$data_dir/util/logs" ]
then
	mkdir -p "$TEST_LOGS_OUT"
	cp -R "$data_dir/util/logs/." "$TEST_LOGS_OUT/"
	echo
	echo "Logs of this run are kept in $TEST_LOGS_OUT"
fi

rm -rf "$data_dir"

exit $test_result
