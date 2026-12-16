all: pensebem.js pensebem-min.svg index.html

pensebem-min.svg: pensebem.svg pensebem-realistic.svg deindent.py scour/scour.py Makefile
	python2 scour/scour.py -i pensebem-realistic.svg -o pensebem-min-tmp.svg --create-groups --enable-comment-stripping --remove-metadata --no-renderer-workaround --strip-xml-prolog
	python2 ./deindent.py pensebem-min-tmp.svg > pensebem-min.svg
	sed -i -e 's/PB\.init/window.PB_init/g' pensebem-min.svg
	sed -i -e 's/PB\.buttonPress/window.PB_buttonPress/g' pensebem-min.svg
	sed -i -e 's/<script[^>]*>//g' pensebem-min.svg
	rm -f pensebem-min-tmp.svg 

index.html: pensebem-min.svg index.html.in Makefile
	echo "`git log -1|grep '^Date:'|cut -d: -f2-`" > last-update.inc
	cpp -std=c89 -fno-extended-identifiers index.html.in | grep -v '^#' | grep -v '^$$' > index.html
	rm -f last-update.inc
	cp index.html html-output

.PHONY: pensebem.js
pensebem.js: Makefile
	cp pensebem.js html-output

clean:
	rm -rf pensebem-min.svg html-output/index.html html-output/pensebem.js index.html



